import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { processRazorpayWebhook } from "../src/webhook-processor.js";

const secret = "refund-webhook-test-secret";
const paymentId = "pay_test123";

function fixture(providerStatus, action = "processed") {
  const calls = [];
  const pool = { async query(sql, values) {
    calls.push({ sql: sql.replace(/\\s+/g, " ").trim(), values });
    return { rowCount: 1, rows: [{ result: { action } }] };
  } };
  const event = {
    event: providerStatus === "processed" ? "refund.processed" : providerStatus === "failed" ? "refund.failed" : "refund.created",
    payload: { refund: { entity: {
      id: "rfnd_test123", payment_id: paymentId, amount: 12500,
      currency: "INR", status: providerStatus,
    } } },
  };
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  return { pool, calls, rawBody, signature };
}

async function run(providerStatus, action = "processed") {
  const f = fixture(providerStatus, action);
  const result = await processRazorpayWebhook({
    pool: f.pool, rawBody: f.rawBody, signature: f.signature,
    eventId: "evt_refund_test_123", secret,
  });
  return { ...f, result };
}

test("processed refund event is passed to the atomic SQL function", async () => {
  const f = await run("processed", "processed");
  assert.equal(f.result.status, 200);
  assert.match(f.result.body, /confirmed/);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].sql, /private\\.pfa_process_razorpay_refund_event/);
  assert.deepEqual(f.calls[0].values, [
    "evt_refund_test_123", "refund.processed", "rfnd_test123",
    paymentId, 12500, "INR", "processed", null,
  ]);
});

test("pending refund stays pending and failed refund requires PFA follow-up", async () => {
  const pending = await run("pending", "provider_pending");
  assert.equal(pending.result.status, 200);
  assert.match(pending.result.body, /pending/);
  const failed = await run("failed", "provider_failed");
  assert.equal(failed.result.status, 200);
  assert.match(failed.result.body, /follow-up/);
});

test("duplicate refund event is acknowledged without a second database workflow", async () => {
  const duplicate = await run("processed", "duplicate");
  assert.equal(duplicate.result.status, 200);
  assert.match(duplicate.result.body, /Duplicate/);
  assert.equal(duplicate.calls.length, 1);
});

test("invalid refund webhook amount is rejected before database access", async () => {
  const f = fixture("processed");
  const event = JSON.parse(f.rawBody.toString("utf8"));
  event.payload.refund.entity.amount = 0;
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  const result = await processRazorpayWebhook({
    pool: { async query() { assert.fail("database must not be touched"); } },
    rawBody, signature, eventId: "evt_invalid_refund", secret,
  });
  assert.equal(result.status, 400);
});
