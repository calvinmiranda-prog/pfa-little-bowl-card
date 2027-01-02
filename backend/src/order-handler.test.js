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
const body = { requestType: "sponsor_day", requestId: "11111111-1111-4111-8111-111111111111" };
const key = "K".repeat(43);

test("order handler requires an idempotency key before touching storage", async () => {
  let calls = 0;
  const handler = createOrderHandler({
    pool: {}, provider: {}, keyId: "rzp_test_key",
    claimAttempt: async () => { calls++; },
  });
  const res = response();
  await handler(request(body), res, assert.fail);
  assert.equal(res.statusCode, 428);
  assert.equal(calls, 0);
});

test("order handler rejects invalid body before storage", async () => {
  let calls = 0;
  const handler = createOrderHandler({
    pool: {}, provider: {}, keyId: "rzp_test_key",
    claimAttempt: async () => { calls++; },
  });
  const res = response();
  await handler(request({ requestType: "other", requestId: "x" }, key), res, assert.fail);
  assert.equal(res.statusCode, 400);
  assert.equal(calls, 0);
});

test("order handler maps a new durable claim to a provider order response", async () => {
  const calls = [];
  const handler = createOrderHandler({
    pool: {}, provider: {}, keyId: "rzp_test_key",
    claimAttempt: async (input) => {
      calls.push(["claim", input.requestType, input.requestId, input.idempotencyKey]);
      return {
        action: "claimed", attemptId: "attempt", requestType: body.requestType,
        requestId: body.requestId, paymentTransactionId: "pay-tx",
        receipt: "pfa_receipt", amountPaise: 250000, currency: "INR", state: "creating",
      };
    },
    orderFlow: async (input) => {
      calls.push(["order", input.attempt.id, input.freshClaim]);
      return { action: "order_ready", orderId: "order_123" };
    },
  });
  const res = response();
  await handler(request(body, key), res, (e) => { throw e; });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.orderId, "order_123");
  assert.equal(res.body.paymentTransactionId, "pay-tx");
  assert.deepEqual(calls, [
    ["claim", body.requestType, body.requestId, key],
    ["order", "attempt", true],
  ]);
});

test("order handler returns 202 for uncertain provider result and tells caller to reuse key", async () => {
  const handler = createOrderHandler({
    pool: {}, provider: {}, keyId: "rzp_test_key",
    claimAttempt: async () => ({
      action: "claimed", attemptId: "attempt", requestType: body.requestType,
      requestId: body.requestId, paymentTransactionId: "pay-tx",
      receipt: "pfa_receipt", amountPaise: 250000, currency: "INR", state: "creating",
    }),
    orderFlow: async () => ({ action: "reconciliation_required" }),
  });
  const res = response();
  await handler(request(body, key), res, (e) => { throw e; });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.status, "reconciliation_pending");
});

test("order handler returns service unavailable when PFA payment policy is unset", async () => {
  const handler = createOrderHandler({
    pool: {}, provider: {}, keyId: "rzp_test_key",
    claimAttempt: async () => ({ action: "payment_policy_not_configured" }),
  });
  const res = response();
  await handler(request(body, key), res, (e) => { throw e; });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "Online donation policy has not been configured.");
});
