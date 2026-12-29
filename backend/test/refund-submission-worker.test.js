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
  const client = {
    async query(sql, values = []) {
      const q = sql.replace(/\\s+/g, " ").trim();
      queries.push({ q, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(q)) return { rowCount: 0, rows: [] };
      if (q.includes("SELECT sponsor_day_request_id, flexible_donation_request_id")) {
        return { rowCount: 1, rows: [{ sponsor_day_request_id: "22222222-2222-4222-8222-222222222222", flexible_donation_request_id: null }] };
      }
      if (q.includes("SELECT id FROM public.sponsor_day_requests")) return { rowCount: 1, rows: [{ id: "22222222-2222-4222-8222-222222222222" }] };
      if (q.includes("SELECT id, amount_paise, currency, status, gateway_payment_id")) {
        return { rowCount: 1, rows: [{ id: claim.payment_transaction_id, amount_paise: 12500, currency: "INR", status: "verified_paid", gateway_payment_id: "pay_test123" }] };
      }
      if (q.includes("SELECT id, status, amount_paise, currency, refund_method")) {
        return { rowCount: 1, rows: [{ id: claim.refund_request_id, status: "processing", amount_paise: 12500, currency: "INR", refund_method: "gateway", provider_refund_id: null }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  return {
    queries,
    async query(sql) {
      assert.match(sql, /pfa_claim_refund_submission/);
      return { rowCount: 1, rows: [claim] };
    },
    async connect() { return client; },
  };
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
  const update = pool.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests"));
  assert.equal(update.values[1], "provider_pending");
  assert.equal(pool.queries.some(x => x.q.includes("UPDATE public.payment_transactions")), false);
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
  const update = pool.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests"));
  assert.equal(update.values[1], "manual_review");
  assert.equal(update.values[4], "provider_outcome_unknown");
  const event = pool.queries.find(x => x.q.includes("INSERT INTO public.payment_refund_events"));
  assert.equal(event.values[1], "outcome_unknown");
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
  const update = pool.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests"));
  assert.equal(update.values[1], "manual_review");
  assert.equal(update.values[4], "provider_response_unmatched");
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
