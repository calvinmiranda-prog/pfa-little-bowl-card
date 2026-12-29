import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { processRazorpayWebhook } from "../src/webhook-processor.js";

test("captured payment is delegated as one atomic SQL operation", async () => {
  const calls = [];
  const event = {
    event: "order.paid",
    payload: {
      order: { entity: { id: "order_test_123", amount: 12500, currency: "INR" } },
      payment: { entity: { id: "pay_test_123", order_id: "order_test_123", amount: 12500, currency: "INR", status: "captured" } },
    },
  };
  const rawBody = Buffer.from(JSON.stringify(event));
  const secret = "webhook-test-secret";
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  const pool = { async query(sql, values) {
    calls.push({ sql: sql.replace(/\\s+/g, " ").trim(), values });
    return { rowCount: 1, rows: [{ result: { action: "processed" } }] };
  } };

  const result = await processRazorpayWebhook({
    pool, rawBody, signature, eventId: "evt_test_123", secret,
  });

  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /private\\.pfa_process_razorpay_captured_payment/);
  assert.deepEqual(calls[0].values, [
    "evt_test_123", "order_test_123", "pay_test_123", 12500, "INR",
  ]);
});
