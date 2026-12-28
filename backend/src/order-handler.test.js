import test from "node:test";
import assert from "node:assert/strict";
import { createOrderHandler } from "./order-handler.js";

function response() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}
function request(body, key) {
  return { body, get(name) { return name.toLowerCase() === "idempotency-key" ? key : undefined; } };
}

test("order handler requires an idempotency key before touching storage", async () => {
  let calls = 0;
  const handler = createOrderHandler({
    pool: { async connect() { calls += 1; throw new Error("must not connect"); } },
    provider: {}, keyId: "rzp_test_key",
  });
  const res = response();
  await handler(request({ requestType: "sponsor_day", requestId: "11111111-1111-4111-8111-111111111111" }), res, assert.fail);
  assert.equal(res.statusCode, 428);
  assert.equal(calls, 0);
});

test("order handler rejects invalid body before storage", async () => {
  let calls = 0;
  const handler = createOrderHandler({
    pool: { async connect() { calls += 1; throw new Error("must not connect"); } },
    provider: {}, keyId: "rzp_test_key",
  });
  const res = response();
  await handler(request({ requestType: "other", requestId: "x" }, "K".repeat(43)), res, assert.fail);
  assert.equal(res.statusCode, 400);
  assert.equal(calls, 0);
});

test("order handler maps a new durable claim to a provider order response", async () => {
  const calls = [];
  const pool = {
    async connect() {
      return { async query(sql) {
        calls.push(sql);
        if (sql.includes("FROM public.sponsor_day_requests")) return { rowCount: 1, rows: [{ id: "req", amount_paise: 250000, currency: "INR" }] };
        if (sql.includes("SELECT id, state, provider_order_id")) return { rowCount: 1, rows: [{ id: "attempt", state: "creating", provider_order_id: null, payment_transaction_id: "pay-tx" }] };
        if (sql.includes("SELECT status, gateway_order_id")) return { rowCount: 1, rows: [{ status: "pending", gateway_order_id: null }] };
        if (sql.includes("INSERT INTO public.payment_order_attempts")) return { rowCount: 1, rows: [{ id: "attempt", provider_receipt: "pfa_receipt", state: "creating" }] };
        if (sql.includes("idempotency_key_hash")) return { rowCount: 0, rows: [] };
        if (sql.includes("state IN")) return { rowCount: 0, rows: [] };
        if (sql.includes("INSERT INTO public.payment_transactions")) return { rowCount: 1, rows: [{ id: "pay-tx" }] };
        if (sql.includes("SELECT id, state, provider_order_id")) return { rowCount: 1, rows: [{ id: "attempt", state: "creating", provider_order_id: null, payment_transaction_id: "pay-tx" }] };
        if (sql.includes("SELECT status, gateway_order_id")) return { rowCount: 1, rows: [{ status: "pending", gateway_order_id: null }] };
        return { rowCount: 1, rows: [{ id: "attempt" }] };
      }, release() {} };
    },
    async query(sql) {
      calls.push(sql);
      if (sql.includes("SELECT id, state, provider_order_id")) return { rowCount: 1, rows: [{ id: "attempt", state: "creating", provider_order_id: null, payment_transaction_id: "pay-tx" }] };
      if (sql.includes("SELECT status, gateway_order_id")) return { rowCount: 1, rows: [{ status: "pending", gateway_order_id: null }] };
      return { rowCount: 1, rows: [] };
    },
  };
  const handler = createOrderHandler({
    pool,
    provider: { async createOrder(payload) {
      assert.equal(payload.receipt, "pfa_receipt");
      return { id: "order_123", receipt: payload.receipt, amount: payload.amount, currency: payload.currency, notes: payload.notes };
    } },
    keyId: "rzp_test_key",
  });
  const res = response();
  await handler(request({ requestType: "sponsor_day", requestId: "11111111-1111-4111-8111-111111111111" }, "K".repeat(43)), res, (e) => { throw e; });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.equal(res.body.orderId, "order_123");
  assert.equal(res.body.paymentTransactionId, "pay-tx");
});

test("order handler returns 202 for uncertain provider result and tells caller to reuse key", async () => {
  const handler = createOrderHandler({
    pool: { async connect() { return { async query(sql) {
      if (sql.includes("FROM public.sponsor_day_requests")) return { rowCount: 1, rows: [{ id: "req", amount_paise: 250000, currency: "INR" }] };
      if (sql.includes("INSERT INTO public.payment_order_attempts")) return { rowCount: 1, rows: [{ id: "attempt", provider_receipt: "pfa_receipt", state: "creating" }] };
      if (sql.includes("idempotency_key_hash") || sql.includes("state IN")) return { rowCount: 0, rows: [] };
      if (sql.includes("INSERT INTO public.payment_transactions")) return { rowCount: 1, rows: [{ id: "pay-tx" }] };
      return { rowCount: 0, rows: [] };
    }, release() {} }; } },
    provider: { async createOrder() { throw new Error("timeout"); } },
    keyId: "rzp_test_key",
  });
  const res = response();
  await handler(request({ requestType: "sponsor_day", requestId: "11111111-1111-4111-8111-111111111111" }, "K".repeat(43)), res, (e) => { throw e; });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.status, "reconciliation_pending");
});
