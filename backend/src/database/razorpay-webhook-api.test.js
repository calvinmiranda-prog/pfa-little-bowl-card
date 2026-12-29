import test from "node:test";
import assert from "node:assert/strict";
import { createRazorpayWebhookDatabaseApi } from "./database/razorpay-webhook-api.js";

const input = {
  eventId: "evt_test_123",
  orderId: "order_test_123",
  paymentId: "pay_test_123",
  amountPaise: 100,
  currency: "INR",
};

test("captured payment adapter invokes only the fixed atomic database function", async () => {
  let captured;
  const api = createRazorpayWebhookDatabaseApi({
    pool: { async query(sql, params) {
      captured = { sql, params };
      return { rowCount: 1, rows: [{ result: { action: "processed" } }] };
    } },
  });
  assert.deepEqual(await api.processCapturedPayment(input), { action: "processed" });
  assert.match(captured.sql, /^SELECT private\.pfa_process_razorpay_captured_payment/);
  assert.deepEqual(captured.params, [
    input.eventId, input.orderId, input.paymentId, input.amountPaise, input.currency,
  ]);
});

test("captured payment adapter rejects malformed provider data before SQL", async () => {
  let calls = 0;
  const api = createRazorpayWebhookDatabaseApi({
    pool: { async query() { calls += 1; return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.processCapturedPayment({ ...input, paymentId: "not-a-payment-id" }), /invalid captured-payment/i);
  await assert.rejects(api.processCapturedPayment({ ...input, amountPaise: 0 }), /invalid captured-payment/i);
  assert.equal(calls, 0);
});

test("captured payment adapter fails closed on malformed function result", async () => {
  const api = createRazorpayWebhookDatabaseApi({
    pool: { async query() { return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.processCapturedPayment(input), /invalid result/i);
});
