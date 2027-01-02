import test from "node:test";
import assert from "node:assert/strict";
import { createRefundSubmissionWorker } from "../src/refund-submission-worker.js";

const claim = {
  refund_request_id: "33333333-3333-4333-8333-333333333333",
  payment_transaction_id: "11111111-1111-4111-8111-111111111111",
  provider_payment_id: "pay_test123",
  amount_paise: 12500,
  currency: "INR",
  provider_idempotency_key: "pfa_refund_33333333-3333-4333-8333-333333333333",
  provider_receipt: "pfa_33333333333343338333333333333333",
};

function makePool() {
  const queries = [];
  const pool = {
    queries,
    async query(sql, values = []) {
      const q = sql.replace(/\\s+/g, " ").trim();
      queries.push({ q, values });
      if (q.includes("pfa_claim_refund_submission")) {
        return { rowCount: 1, rows: [claim] };
      }
      if (q.includes("pfa_record_refund_submission_outcome")) {
        const unknown = values[5] === "unknown";
        return {
          rowCount: 1,
          rows: [{
            status: unknown ? "manual_review" : "provider_pending",
            event_type: unknown ? "outcome_unknown" : "provider_submitted",
          }],
        };
      }
      return { rowCount: 0, rows: [] };
    },
  };
  return pool;
}

test("submits one claimed refund with stored amount, receipt and stable idempotency key", async () => {
  const pool = makePool();
  const calls = [];
  const worker = createRefundSubmissionWorker({
    pool,
    provider: { async createRefund(paymentId, options) {
      calls.push({ paymentId, options });
      return { id: "rfnd_test123", payment_id: paymentId, amount: 12500, currency: "INR", status: "processed" };
    } },
  });
  const result = await worker();
  assert.equal(result.status, "provider_pending");
  assert.equal(result.providerRefundId, "rfnd_test123");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].paymentId, "pay_test123");
  assert.equal(calls[0].options.amountPaise, 12500);
  assert.equal(calls[0].options.idempotencyKey, claim.provider_idempotency_key);
  assert.equal(calls[0].options.receipt, claim.provider_receipt);
  const outcome = pool.queries.find(x => x.q.includes("pfa_record_refund_submission_outcome"));
  assert.equal(outcome.values[5], "provider_response");
  assert.equal(outcome.values[6], "rfnd_test123");
  assert.equal(pool.queries.some(x => /(?:UPDATE|INSERT|SELECT).*public\\.(?:payment_refund_requests|payment_transactions)/i.test(x.q)), false);
});

test("unknown provider outcome is manual review and never retried by this invocation", async () => {
  const pool = makePool();
  let calls = 0;
  const worker = createRefundSubmissionWorker({
    pool,
    provider: { async createRefund() { calls += 1; throw new Error("network timeout"); } },
  });
  const result = await worker();
  assert.equal(result.status, "manual_review");
  assert.equal(calls, 1);
  const outcome = pool.queries.find(x => x.q.includes("pfa_record_refund_submission_outcome"));
  assert.equal(outcome.values[5], "unknown");
  assert.equal(outcome.values[8], "provider_outcome_unknown");
});

test("unmatched provider response is not accepted as a refund and is sent to manual review", async () => {
  const pool = makePool();
  const worker = createRefundSubmissionWorker({
    pool,
    provider: { async createRefund() {
      return { id: "rfnd_other", payment_id: "pay_wrong", amount: 1, currency: "INR", status: "processed" };
    } },
  });
  const result = await worker();
  assert.equal(result.status, "manual_review");
  const outcome = pool.queries.find(x => x.q.includes("pfa_record_refund_submission_outcome"));
  assert.equal(outcome.values[5], "unknown");
  assert.equal(outcome.values[8], "provider_response_unmatched");
});

test("no requested refund means worker stays idle without contacting Razorpay", async () => {
  const pool = makePool();
  pool.query = async () => ({ rowCount: 0, rows: [] });
  let calls = 0;
  const worker = createRefundSubmissionWorker({
    pool,
    provider: { async createRefund() { calls += 1; } },
  });
  assert.deepEqual(await worker(), { status: "idle" });
  assert.equal(calls, 0);
});
