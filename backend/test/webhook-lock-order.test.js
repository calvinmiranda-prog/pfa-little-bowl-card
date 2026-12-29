import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { processRazorpayWebhook } from "../src/webhook-processor.js";

test("webhook locks the donation request before the payment transaction", async () => {
  const queries = [];
  const paymentTransactionId = "11111111-1111-4111-8111-111111111111";
  const requestId = "22222222-2222-4222-8222-222222222222";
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
  const client = {
    async query(sql) {
      const normalized = sql.replace(/\\s+/g, " ").trim();
      queries.push(normalized);
      if (normalized.startsWith("INSERT INTO public.webhook_events")) return { rowCount: 1, rows: [{ id: "event-row" }] };
      if (normalized.includes("SELECT id, sponsor_day_request_id, flexible_donation_request_id")) {
        return { rowCount: 1, rows: [{ id: paymentTransactionId, sponsor_day_request_id: requestId, flexible_donation_request_id: null }] };
      }
      if (normalized.includes("SELECT id FROM public.sponsor_day_requests")) return { rowCount: 1, rows: [{ id: requestId }] };
      if (normalized.includes("SELECT id, amount_paise, currency, status, gateway_payment_id")) {
        return { rowCount: 1, rows: [{ id: paymentTransactionId, amount_paise: 12500, currency: "INR", status: "created", gateway_payment_id: null }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };

  const result = await processRazorpayWebhook({
    pool, rawBody, signature, eventId: "evt_test_123", secret,
  });

  assert.equal(result.status, 200);
  const parentLock = queries.findIndex(q => q.includes("SELECT id FROM public.sponsor_day_requests"));
  const paymentLock = queries.findIndex(q => q.includes("SELECT id, amount_paise, currency, status, gateway_payment_id"));
  assert.ok(parentLock >= 0, "parent donation request must be locked");
  assert.ok(paymentLock > parentLock, "payment row must be locked after its parent request");
  assert.ok(queries.some(q => q.startsWith("COMMIT")));
});
