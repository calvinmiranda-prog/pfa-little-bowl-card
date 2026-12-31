import test from "node:test";
import assert from "node:assert/strict";
import { createRefundReconciliationWorker } from "../src/refund-reconciliation-worker.js";

const candidate = {
  refund_request_id: "33333333-3333-4333-8333-333333333333",
  payment_transaction_id: "11111111-1111-4111-8111-111111111111",
  amount_paise: 25000, currency: "INR", refund_status: "manual_review",
  provider_refund_id: null, provider_payment_id: "pay_test123",
  claim_token: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
const providerRefund = {
  id: "rfnd_test123", payment_id: "pay_test123", amount: 25000,
  currency: "INR", status: "processed",
  receipt: "pfa_33333333333343338333333333333333",
};

function fixture({ selected = [candidate], persistedStatus = "succeeded" } = {}) {
  const calls = [];
  const pool = {
    calls,
    async query(sql, values = []) {
      const q = String(sql).replace(/\\s+/g, " ").trim();
      calls.push({ q, values });
      if (q.includes("pfa_claim_refunds_for_reconciliation")) {
        return { rowCount: selected.length, rows: selected };
      }
      if (q.includes("pfa_record_refund_reconciliation")) {
        return { rowCount: 1, rows: [{ status: persistedStatus }] };
      }
      if (q.includes("pfa_defer_refund_reconciliation")) {
        return { rowCount: 1, rows: [{ deferred: true }] };
      }
      throw new Error("Unexpected direct SQL or unknown function: " + q);
    },
  };
  return { pool, calls };
}

test("reconciles exact provider match through the function-only API", async () => {
  const { pool, calls } = fixture();
  let paymentId;
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds(id) { paymentId = id; return { count: 1, items: [providerRefund], incomplete: false }; },
      async getRefund() { throw new Error("unexpected specific lookup"); },
    },
  });
  const result = await worker();
  assert.equal(paymentId, "pay_test123");
  assert.deepEqual(result.results[0], {
    refundRequestId: candidate.refund_request_id, status: "succeeded", providerRefundId: "rfnd_test123",
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0].q, /pfa_claim_refunds_for_reconciliation/);
  assert.match(calls[1].q, /pfa_record_refund_reconciliation/);
});

test("missing provider refund is untouched and never resubmitted", async () => {
  const { pool, calls } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { return { count: 0, items: [], incomplete: false }; },
      async getRefund() { throw new Error("unexpected lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "not_found_deferred_no_resubmission");
  assert.equal(calls.length, 2);
  assert.match(calls[1].q, /pfa_defer_refund_reconciliation/);
});

test("existing provider refund ID is looked up directly and recorded via function", async () => {
  const row = { ...candidate, provider_refund_id: "rfnd_test123" };
  const { pool, calls } = fixture({ selected: [row], persistedStatus: "succeeded" });
  let lookup;
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { throw new Error("unexpected collection lookup"); },
      async getRefund(paymentId, refundId) { lookup = [paymentId, refundId]; return providerRefund; },
    },
  });
  await worker();
  assert.deepEqual(lookup, ["pay_test123", "rfnd_test123"]);
  assert.equal(calls.length, 2);
});

test("provider mismatch is not written to the PFA ledger", async () => {
  const { pool, calls } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { return { count: 1, items: [{ ...providerRefund, amount: 1 }], incomplete: false }; },
      async getRefund() { throw new Error("unexpected lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "provider_match_mismatch_deferred_manual_review");
  assert.equal(calls.length, 2);
  assert.match(calls[1].q, /pfa_defer_refund_reconciliation/);
});


test("specific refund lookup must return the exact requested refund ID", async () => {
  const row = { ...candidate, provider_refund_id: "rfnd_expected123" };
  const { pool, calls } = fixture({ selected: [row] });
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { throw new Error("unexpected collection lookup"); },
      async getRefund() { return providerRefund; },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "provider_match_mismatch_deferred_manual_review");
  assert.equal(calls.length, 2);
  assert.match(calls[1].q, /pfa_defer_refund_reconciliation/);
  assert.doesNotMatch(calls.map(call => call.q).join(" "), /pfa_record_refund_reconciliation/);
});

test("incomplete provider listing is not treated as no match or finalised", async () => {
  const { pool, calls } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { return { items: [providerRefund], incomplete: true }; },
      async getRefund() { throw new Error("unexpected lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "provider_collection_incomplete_deferred");
  assert.equal(calls.length, 2);
  assert.match(calls[1].q, /pfa_defer_refund_reconciliation/);
});

test("worker rejects malformed database result and invalid batch size", async () => {
  const { pool } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: { async getRefunds() { return { items: [], incomplete: false }; }, async getRefund() { return {}; } },
  });
  await assert.rejects(worker({ limit: 101 }), /batch size/);
  const malformed = createRefundReconciliationWorker({
    pool: { async query() { return { rowCount: 1, rows: [{}] }; } },
    provider: { async getRefunds() { return { items: [], incomplete: false }; }, async getRefund() { return {}; } },
  });
  await assert.rejects(malformed(), /invalid|provider|refund/i);
});
