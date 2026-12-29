import test from "node:test";
import assert from "node:assert/strict";
import { createOrRecoverOrder, matchesAttempt } from "./provider-orders.js";

const attempt = {
  id: "attempt-1",
  request_type: "sponsor_day",
  request_id: "11111111-1111-4111-8111-111111111111",
  payment_transaction_id: "22222222-2222-4222-8222-222222222222",
  amount_paise: 250000,
  currency: "INR",
  provider_receipt: "pfa_receipt_123",
  state: "creating",
};
const order = {
  id: "order_test_1",
  receipt: attempt.provider_receipt,
  amount: 250000,
  currency: "INR",
  notes: {
    pfa_payment_transaction_id: attempt.payment_transaction_id,
    pfa_request_type: attempt.request_type,
    pfa_request_id: attempt.request_id,
  },
};

function fakePool({ currentState = "creating" } = {}) {
  const log = [];
  const client = {
    async query(sql, params = []) {
      log.push({ sql, params });
      if (sql.includes("SELECT request_type, request_id")) {
        return { rowCount: 1, rows: [{ request_type: attempt.request_type, request_id: attempt.request_id }] };
      }
      if (sql.includes("SELECT id, state, provider_order_id")) {
        return { rowCount: 1, rows: [{
          id: attempt.id, state: currentState, provider_order_id: null,
          payment_transaction_id: attempt.payment_transaction_id,
        }] };
      }
      if (sql.includes("SELECT state, payment_transaction_id")) {
        return { rowCount: 1, rows: [{
          state: currentState, payment_transaction_id: attempt.payment_transaction_id,
        }] };
      }
      if (sql.includes("SELECT status, gateway_order_id")) {
        return { rowCount: 1, rows: [{ status: "pending", gateway_order_id: null }] };
      }
      if (sql.includes("UPDATE public.payment_order_attempts")) return { rowCount: 1, rows: [{ id: attempt.id }] };
      return { rowCount: 1, rows: [] };
    },
    release() { log.push({ sql: "RELEASE" }); },
  };
  return {
    log,
    pool: {
      async connect() { return client; },
      async query(sql, params = []) { log.push({ sql, params }); return { rowCount: 1, rows: [] }; },
    },
  };
}

test("provider order must match receipt, amount, currency and PFA notes", () => {
  assert.equal(matchesAttempt(order, attempt), true);
  assert.equal(matchesAttempt({ ...order, amount: 100 }, attempt), false);
  assert.equal(matchesAttempt({ ...order, receipt: "other" }, attempt), false);
  assert.equal(matchesAttempt({ ...order, notes: {} }, attempt), false);
});

test("successful create persists provider order and marks attempt created", async () => {
  const { pool, log } = fakePool();
  let createCalls = 0;
  const result = await createOrRecoverOrder({
    pool,
    provider: { async createOrder(payload) {
      createCalls += 1;
      assert.equal(payload.receipt, attempt.provider_receipt);
      assert.equal(payload.amount, attempt.amount_paise);
      return order;
    } },
    attempt,
    freshClaim: true,
  });
  assert.deepEqual(result, { action: "order_ready", orderId: "order_test_1" });
  assert.equal(createCalls, 1);
  assert.ok(log.some((entry) => entry.sql.includes("UPDATE public.payment_transactions")));
  assert.ok(log.some((entry) => entry.sql.includes("UPDATE public.payment_order_attempts")));
  assert.ok(log.some((entry) => entry.sql === "COMMIT"));
});

test("webhook-verified payment remains verified and completes the order attempt", async () => {
  const { pool, log } = fakePool();
  const originalConnect = pool.connect;
  pool.connect = async () => {
    const client = await originalConnect();
    const originalQuery = client.query;
    client.query = async (sql, params = []) => {
      if (sql.includes("SELECT status, gateway_order_id")) {
        log.push({ sql, params });
        return { rowCount: 1, rows: [{ status: "verified_paid", gateway_order_id: order.id }] };
      }
      return originalQuery(sql, params);
    };
    return client;
  };
  const result = await createOrRecoverOrder({
    pool,
    provider: { async createOrder() { return order; } },
    attempt,
    freshClaim: true,
  });
  assert.deepEqual(result, { action: "already_completed", orderId: order.id });
  assert.equal(log.some((entry) => entry.sql.includes("SET gateway_order_id = $1, status = 'pending'")), false);
  assert.ok(log.some((entry) => entry.sql.includes("SET provider_order_id = $1, state = $2")));
  assert.ok(log.some((entry) => entry.params?.[1] === "completed"));
});

test("uncertain provider create is blocked and never creates a replacement", async () => {
  const { pool, log } = fakePool();
  let recoveryQueries = 0;
  const result = await createOrRecoverOrder({
    pool,
    provider: {
      async createOrder() { throw new Error("timeout"); },
      async getOrdersByReceipt() { recoveryQueries += 1; return { items: [] }; },
    },
    attempt,
    freshClaim: true,
  });
  assert.deepEqual(result, { action: "reconciliation_required" });
  assert.equal(recoveryQueries, 0);
  assert.ok(log.some((entry) => entry.sql.includes("state = 'reconciliation_required'")));
  assert.ok(log.some((entry) => entry.sql === "BEGIN"));
  assert.ok(log.some((entry) => entry.sql === "COMMIT"));
  assert.ok(log.some((entry) => entry.sql.includes("SET status = 'verification_required'")));
});

test("reconciliation failure does not downgrade a completed attempt", async () => {
  const { pool, log } = fakePool({ currentState: "completed" });
  const result = await createOrRecoverOrder({
    pool,
    provider: { async createOrder() { throw new Error("timeout"); } },
    attempt,
    freshClaim: true,
  });
  assert.deepEqual(result, { action: "reconciliation_required" });
  assert.equal(log.some((entry) => entry.sql.includes("SET state = 'reconciliation_required'")), false);
  assert.equal(log.some((entry) => entry.sql.includes("SET status = 'verification_required'")), false);
  assert.ok(log.some((entry) => entry.sql === "COMMIT"));
});

test("reconciliation attaches exactly one matching order by saved receipt", async () => {
  const { pool, log } = fakePool({ currentState: "reconciliation_required" });
  const result = await createOrRecoverOrder({
    pool,
    provider: {
      async createOrder() { assert.fail("must not create during recovery"); },
      async getOrdersByReceipt(receipt) {
        assert.equal(receipt, attempt.provider_receipt);
        return { items: [order] };
      },
    },
    attempt: { ...attempt, state: "reconciliation_required" },
  });
  assert.deepEqual(result, { action: "order_ready", orderId: "order_test_1" });
  assert.ok(log.some((entry) => entry.sql.includes("UPDATE public.payment_order_attempts")));
});

test("zero receipt results remain retryable; multiple or mismatched results require manual reconciliation", async () => {
  {
    const { pool, log } = fakePool({ currentState: "reconciliation_required" });
    const result = await createOrRecoverOrder({
      pool,
      provider: { async getOrdersByReceipt() { return { items: [] }; } },
      attempt: { ...attempt, state: "reconciliation_required" },
    });
    assert.deepEqual(result, { action: "reconciliation_required" });
    assert.equal(log.some((entry) => entry.sql.includes("UPDATE public.payment_order_attempts")), false);
  }
  for (const items of [[order, order], [{ ...order, amount: 1 }]]) {
    const { pool, log } = fakePool({ currentState: "reconciliation_required" });
    const result = await createOrRecoverOrder({
      pool,
      provider: { async getOrdersByReceipt() { return { items }; } },
      attempt: { ...attempt, state: "reconciliation_required" },
    });
    assert.deepEqual(result, { action: "manual_reconciliation_required" });
    assert.equal(log.some((entry) => entry.sql.includes("UPDATE public.payment_order_attempts")), false);
  }
});

test("stale creating attempt is reconciled by receipt and never posted again", async () => {
  const { pool, log } = fakePool({ currentState: "creating" });
  let createCalls = 0;
  const result = await createOrRecoverOrder({
    pool,
    provider: {
      async createOrder() { createCalls += 1; throw new Error("must not be called"); },
      async getOrdersByReceipt() { return { items: [order] }; },
    },
    attempt,
  });
  assert.deepEqual(result, { action: "order_ready", orderId: "order_test_1" });
  assert.equal(createCalls, 0);
  assert.ok(log.some((entry) => entry.sql.includes("state = 'reconciliation_required'")));
});
