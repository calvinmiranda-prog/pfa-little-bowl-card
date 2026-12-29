import test from "node:test";
import assert from "node:assert/strict";
import { createRefundReconciliationWorker } from "../src/refund-reconciliation-worker.js";

const candidate = {
  id: "33333333-3333-4333-8333-333333333333",
  payment_transaction_id: "11111111-1111-4111-8111-111111111111",
  amount_paise: 25000,
  currency: "INR",
  status: "manual_review",
  provider_refund_id: null,
  gateway_payment_id: "pay_test123",
};
const providerRefund = {
  id: "rfnd_test123",
  payment_id: "pay_test123",
  amount: 25000,
  currency: "INR",
  status: "processed",
  receipt: "pfa_33333333333343338333333333333333",
};

function fixture({ selected = [candidate], storedStatus = "manual_review" } = {}) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      const q = sql.replace(/\s+/g, " ").trim();
      calls.push({ q, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(q)) return { rowCount: 0, rows: [] };
      if (q.includes("SELECT sponsor_day_request_id, flexible_donation_request_id")) {
        return { rowCount: 1, rows: [{ sponsor_day_request_id: "22222222-2222-4222-8222-222222222222", flexible_donation_request_id: null }] };
      }
      if (q.includes("SELECT id FROM public.sponsor_day_requests")) {
        return { rowCount: 1, rows: [{ id: "22222222-2222-4222-8222-222222222222" }] };
      }
      if (q.includes("SELECT id, amount_paise, currency, status, gateway_payment_id")) {
        return { rowCount: 1, rows: [{ id: candidate.payment_transaction_id, amount_paise: 25000, currency: "INR", status: "verified_paid", gateway_payment_id: "pay_test123" }] };
      }
      if (q.includes("SELECT id, status, amount_paise, currency, provider_refund_id")) {
        return { rowCount: 1, rows: [{ id: candidate.id, status: storedStatus, amount_paise: 25000, currency: "INR", provider_refund_id: null }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = {
    calls,
    async query(sql, values) {
      calls.push({ q: sql.replace(/\s+/g, " ").trim(), values });
      return { rowCount: selected.length, rows: selected };
    },
    async connect() { return client; },
  };
  return { pool, calls };
}

test("reconciles an exact provider refund match and only then finalises the payment", async () => {
  const { pool, calls } = fixture();
  let listPayment;
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds(paymentId) {
        listPayment = paymentId;
        return { count: 1, items: [providerRefund], incomplete: false };
      },
      async getRefund() { throw new Error("unexpected specific lookup"); },
    },
  });
  const result = await worker();
  assert.equal(listPayment, "pay_test123");
  assert.deepEqual(result.results[0], {
    refundRequestId: candidate.id, status: "succeeded", providerRefundId: "rfnd_test123",
  });
  const parentIndex = calls.findIndex(x => x.q.includes("sponsor_day_requests") && x.q.includes("FOR UPDATE"));
  const paymentIndex = calls.findIndex(x => x.q.includes("payment_transactions") && x.q.includes("FOR UPDATE"));
  const refundIndex = calls.findIndex(x => x.q.includes("payment_refund_requests") && x.q.includes("FOR UPDATE"));
  assert.ok(parentIndex >= 0 && parentIndex < paymentIndex && paymentIndex < refundIndex);
  assert.ok(calls.some(x => x.q.includes("UPDATE public.payment_transactions SET status = 'refunded'")));
});

test("a missing provider refund is left untouched and is never resubmitted", async () => {
  const { pool, calls } = fixture();
  let listCalls = 0;
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { listCalls += 1; return { count: 0, items: [], incomplete: false }; },
      async getRefund() { throw new Error("unexpected specific lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "not_found_no_resubmission");
  assert.equal(listCalls, 1);
  assert.equal(calls.some(x => x.q.includes("UPDATE public.payment_refund_requests")), false);
});

test("an existing provider refund ID is looked up directly", async () => {
  const row = { ...candidate, provider_refund_id: "rfnd_test123" };
  const { pool } = fixture({ selected: [row] });
  let lookup;
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { throw new Error("unexpected collection lookup"); },
      async getRefund(paymentId, refundId) {
        lookup = [paymentId, refundId];
        return providerRefund;
      },
    },
  });
  await worker();
  assert.deepEqual(lookup, ["pay_test123", "rfnd_test123"]);
});

test("provider mismatch is not written into the PFA ledger", async () => {
  const { pool, calls } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() {
        return { count: 1, items: [{ ...providerRefund, amount: 1 }], incomplete: false };
      },
      async getRefund() { throw new Error("unexpected specific lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "provider_match_mismatch_manual_review");
  assert.equal(calls.some(x => x.q.includes("UPDATE public.payment_refund_requests")), false);
});

test("reconciliation batch size is bounded", async () => {
  const { pool } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: { async getRefunds() { return { items: [], incomplete: false }; }, async getRefund() { return {}; } },
  });
  await assert.rejects(worker({ limit: 101 }), /batch size/);
});

test("incomplete provider refund listing cannot be treated as no match or finalised", async () => {
  const { pool, calls } = fixture();
  const worker = createRefundReconciliationWorker({
    pool,
    provider: {
      async getRefunds() { return { items: [providerRefund], incomplete: true }; },
      async getRefund() { throw new Error("unexpected specific lookup"); },
    },
  });
  const result = await worker();
  assert.equal(result.results[0].status, "provider_collection_incomplete_manual_review");
  assert.equal(calls.some(x => x.q.includes("UPDATE public.payment_refund_requests")), false);
});
