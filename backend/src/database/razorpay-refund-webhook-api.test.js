import test from "node:test";
import assert from "node:assert/strict";
import { createRazorpayRefundWebhookDatabaseApi } from "./razorpay-refund-webhook-api.js";

const input = {
  eventId: "evt_refund_123",
  eventType: "refund.processed",
  refundId: "rfnd_test123",
  paymentId: "pay_test123",
  amountPaise: 100,
  currency: "INR",
  providerStatus: "processed",
  failureCode: null,
};

test("refund webhook adapter invokes only the fixed atomic database function", async () => {
  let captured;
  const api = createRazorpayRefundWebhookDatabaseApi({
    pool: { async query(sql, params) {
      captured = { sql, params };
      return { rowCount: 1, rows: [{ result: { action: "processed" } }] };
    } },
  });
  assert.deepEqual(await api.processRefundEvent(input), { action: "processed" });
  assert.match(captured.sql, /^SELECT private\\.pfa_process_razorpay_refund_event/);
  assert.deepEqual(captured.params, [
    input.eventId, input.eventType, input.refundId, input.paymentId,
    input.amountPaise, input.currency, input.providerStatus, input.failureCode,
  ]);
});

test("refund webhook adapter rejects invalid identifiers, amounts and statuses before SQL", async () => {
  let calls = 0;
  const api = createRazorpayRefundWebhookDatabaseApi({
    pool: { async query() { calls += 1; return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.processRefundEvent({ ...input, refundId: "bad" }), /invalid refund webhook/i);
  await assert.rejects(api.processRefundEvent({ ...input, eventType: "unknown" }), /invalid refund webhook/i);\n  await assert.rejects(api.processRefundEvent({ ...input, eventType: "refund.created", providerStatus: "processed" }), /invalid refund webhook/i);
  await assert.rejects(api.processRefundEvent({ ...input, amountPaise: 0 }), /invalid refund webhook/i);
  await assert.rejects(api.processRefundEvent({ ...input, providerStatus: "unknown" }), /invalid refund webhook/i);
  assert.equal(calls, 0);
});

test("refund webhook adapter fails closed on malformed database result", async () => {
  const api = createRazorpayRefundWebhookDatabaseApi({
    pool: { async query() { return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.processRefundEvent(input), /invalid result/i);
});
