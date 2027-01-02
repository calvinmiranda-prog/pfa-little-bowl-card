import test from "node:test";
import assert from "node:assert/strict";
import { createOrRecoverOrder, matchesAttempt } from "./provider-orders.js";
import { createProviderOrderDatabaseApi } from "./database/provider-order-api.js";

const attempt = {
  id: "11111111-1111-4111-8111-111111111111",
  request_type: "sponsor_day",
  request_id: "22222222-2222-4222-8222-222222222222",
  payment_transaction_id: "33333333-3333-4333-8333-333333333333",
  amount_paise: 250000,
  currency: "INR",
  provider_receipt: "pfa_receipt_123",
  state: "creating",
};
const order = {
  id: "order_test_1", receipt: attempt.provider_receipt,
  amount: 250000, currency: "INR",
  notes: {
    pfa_payment_transaction_id: attempt.payment_transaction_id,
    pfa_request_type: attempt.request_type,
    pfa_request_id: attempt.request_id,
  },
};
function fakeApi({ attach = { action: "order_ready", orderId: order.id },
  reconcile = { action: "marked" } } = {}) {
  const calls = [];
  return {
    calls,
    async attachRazorpayOrder(args) { calls.push(["attach", args]); return attach; },
    async markRazorpayOrderReconciliationRequired(args) { calls.push(["reconcile", args]); return reconcile; },
  };
}

test("provider order must match receipt, amount, currency and PFA notes", () => {
  assert.equal(matchesAttempt(order, attempt), true);
  assert.equal(matchesAttempt({ ...order, amount: 1 }, attempt), false);
  assert.equal(matchesAttempt({ ...order, receipt: "other" }, attempt), false);
  assert.equal(matchesAttempt({ ...order, notes: {} }, attempt), false);
});

test("successful provider create delegates atomic attachment to the database API", async () => {
  const databaseApi = fakeApi();
  let createCalls = 0;
  const result = await createOrRecoverOrder({
    databaseApi,
    provider: { async createOrder(payload) {
      createCalls += 1;
      assert.equal(payload.receipt, attempt.provider_receipt);
      assert.equal(payload.amount, attempt.amount_paise);
      return order;
    } },
    attempt, freshClaim: true,
  });
  assert.deepEqual(result, { action: "order_ready", orderId: order.id });
  assert.equal(createCalls, 1);
  assert.deepEqual(databaseApi.calls, [["attach", { attemptId: attempt.id, orderId: order.id }]]);
});

test("already verified payment can be reported completed by database function", async () => {
  const databaseApi = fakeApi({ attach: { action: "already_completed", orderId: order.id } });
  const result = await createOrRecoverOrder({
    databaseApi,
    provider: { async createOrder() { return order; } },
    attempt, freshClaim: true,
  });
  assert.deepEqual(result, { action: "already_completed", orderId: order.id });
});

test("uncertain provider create marks reconciliation and never creates a replacement", async () => {
  const databaseApi = fakeApi();
  let recoveryQueries = 0;
  const result = await createOrRecoverOrder({
    databaseApi,
    provider: {
      async createOrder() { throw new Error("timeout"); },
      async getOrdersByReceipt() { recoveryQueries += 1; return { items: [] }; },
    },
    attempt, freshClaim: true,
  });
  assert.deepEqual(result, { action: "reconciliation_required" });
  assert.equal(recoveryQueries, 0);
  assert.deepEqual(databaseApi.calls, [["reconcile", {
    attemptId: attempt.id, errorCode: "provider_result_uncertain",
  }]]);
});

test("recovery performs receipt lookup only and attaches exactly one matching order", async () => {
  const databaseApi = fakeApi();
  let createCalls = 0;
  const result = await createOrRecoverOrder({
    databaseApi,
    provider: {
      async createOrder() { createCalls += 1; },
      async getOrdersByReceipt(receipt) { assert.equal(receipt, attempt.provider_receipt); return { items: [order] }; },
    },
    attempt: { ...attempt, state: "reconciliation_required" },
  });
  assert.deepEqual(result, { action: "order_ready", orderId: order.id });
  assert.equal(createCalls, 0);
  assert.equal(databaseApi.calls[0][0], "attach");
});

test("stale create is marked uncertain before lookup and never posted again", async () => {
  const databaseApi = fakeApi();
  let createCalls = 0;
  const result = await createOrRecoverOrder({
    databaseApi,
    provider: {
      async createOrder() { createCalls += 1; },
      async getOrdersByReceipt() { return { items: [order] }; },
    },
    attempt,
  });
  assert.deepEqual(result, { action: "order_ready", orderId: order.id });
  assert.equal(createCalls, 0);
  assert.equal(databaseApi.calls[0][0], "reconcile");
  assert.equal(databaseApi.calls[1][0], "attach");
});

test("zero or ambiguous receipt results do not attach an order", async () => {
  for (const items of [[], [order, order], [{ ...order, amount: 1 }]]) {
    const databaseApi = fakeApi();
    const result = await createOrRecoverOrder({
      databaseApi,
      provider: { async getOrdersByReceipt() { return { items }; } },
      attempt: { ...attempt, state: "reconciliation_required" },
    });
    assert.equal(result.action, items.length === 0 ? "reconciliation_required" : "manual_reconciliation_required");
    assert.equal(databaseApi.calls.length, 0);
  }
});

test("provider-order database adapter exposes only fixed function calls", async () => {
  const calls = [];
  const api = createProviderOrderDatabaseApi({
    pool: { async query(sql, params) {
      calls.push({ sql, params });
      return { rowCount: 1, rows: [{ result: { action: "marked" } }] };
    } },
  });
  const result = await api.markRazorpayOrderReconciliationRequired({
    attemptId: attempt.id, errorCode: "stale_create_recovery",
  });
  assert.deepEqual(result, { action: "marked" });
  assert.match(calls[0].sql, /^SELECT private\.pfa_mark_razorpay_order_reconciliation_required/);
  assert.deepEqual(calls[0].params, [attempt.id, "stale_create_recovery"]);
});

test("provider-order adapter rejects invalid identifiers and error codes", async () => {
  const api = createProviderOrderDatabaseApi({ pool: { async query() { assert.fail("SQL must not run"); } } });
  await assert.rejects(api.attachRazorpayOrder({ attemptId: "", orderId: "bad" }), /invalid provider-order/i);
  await assert.rejects(api.markRazorpayOrderReconciliationRequired({
    attemptId: attempt.id, errorCode: "contains spaces",
  }), /invalid order-reconciliation/i);
});
