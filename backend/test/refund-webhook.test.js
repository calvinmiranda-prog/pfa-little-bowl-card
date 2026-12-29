import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { processRazorpayWebhook } from "../src/webhook-processor.js";

const paymentId = "pay_test_123";
const transactionId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const refundRequestId = "33333333-3333-4333-8333-333333333333";
const secret = "refund-webhook-test-secret";

function fixture(providerStatus, existingStatus = "requested", duplicate = false) {
  const queries = [];
  const client = {
    async query(sql, values = []) {
      const q = sql.replace(/\\s+/g, " ").trim();
      queries.push({ q, values });
      if (q === "BEGIN" || q === "COMMIT" || q === "ROLLBACK") return { rowCount: 0, rows: [] };
      if (q.startsWith("INSERT INTO public.webhook_events")) return { rowCount: duplicate ? 0 : 1, rows: [{ id: "evt-row" }] };
      if (q.includes("SELECT id, sponsor_day_request_id, flexible_donation_request_id")) {
        return { rowCount: 1, rows: [{ id: transactionId, sponsor_day_request_id: requestId, flexible_donation_request_id: null }] };
      }
      if (q.includes("SELECT id FROM public.sponsor_day_requests")) return { rowCount: 1, rows: [{ id: requestId }] };
      if (q.includes("SELECT id, amount_paise, currency, status, gateway_payment_id")) {
        return { rowCount: 1, rows: [{ id: transactionId, amount_paise: 12500, currency: "INR", status: "verified_paid", gateway_payment_id: paymentId }] };
      }
      if (q.includes("FROM public.payment_refund_requests")) {
        return { rowCount: 1, rows: [{ id: refundRequestId, amount_paise: 12500, currency: "INR", status: existingStatus, provider_refund_id: null, refund_method: "gateway" }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const event = {
    event: providerStatus === "processed" ? "refund.processed" : providerStatus === "failed" ? "refund.failed" : "refund.created",
    payload: { refund: { entity: {
      id: "rfnd_test_123", payment_id: paymentId, amount: 12500,
      currency: "INR", status: providerStatus,
    } } },
  };
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  return { pool, rawBody, signature, event, queries };
}

async function run(providerStatus, existingStatus = "requested", duplicate = false) {
  const f = fixture(providerStatus, existingStatus, duplicate);
  const result = await processRazorpayWebhook({
    pool: f.pool, rawBody: f.rawBody, signature: f.signature,
    eventId: "evt_refund_test_123", secret,
  });
  return { ...f, result };
}

test("processed refund webhook confirms full refund and updates payment only after provider confirmation", async () => {
  const f = await run("processed");
  assert.equal(f.result.status, 200);
  assert.match(f.result.body, /confirmed/);
  const updateRefund = f.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests"));
  assert.equal(updateRefund.values[1], "succeeded");
  assert.ok(f.queries.some(x => x.q.includes("UPDATE public.payment_transactions SET status = 'refunded'")));
  const parentLock = f.queries.findIndex(x => x.q.includes("SELECT id FROM public.sponsor_day_requests"));
  const paymentLock = f.queries.findIndex(x => x.q.includes("SELECT id, amount_paise, currency, status, gateway_payment_id"));
  const refundLock = f.queries.findIndex(x => x.q.includes("FROM public.payment_refund_requests"));
  assert.ok(parentLock >= 0 && paymentLock > parentLock && refundLock > paymentLock);
});

test("pending refund stays pending and failed refund remains in manual review", async () => {
  const pending = await run("pending");
  assert.equal(pending.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests")).values[1], "provider_pending");
  assert.equal(pending.queries.some(x => x.q.includes("UPDATE public.payment_transactions SET status = 'refunded'")), false);

  const failed = await run("failed");
  assert.equal(failed.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests")).values[1], "manual_review");
  assert.equal(failed.queries.some(x => x.q.includes("UPDATE public.payment_transactions SET status = 'refunded'")), false);
});

test("out-of-order pending event cannot downgrade manual review and duplicate event is ignored", async () => {
  const latePending = await run("pending", "manual_review");
  assert.equal(latePending.queries.find(x => x.q.includes("UPDATE public.payment_refund_requests")).values[1], "manual_review");

  const duplicate = await run("processed", "requested", true);
  assert.match(duplicate.result.body, /Duplicate/);
  assert.equal(duplicate.queries.some(x => x.q.includes("UPDATE public.payment_refund_requests")), false);
});

test("invalid refund webhook amount is rejected before database access", async () => {
  const f = fixture("processed");
  const event = { ...f.event, payload: { refund: { entity: { ...f.event.payload.refund.entity, amount: 0 } } } };
  const rawBody = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  const result = await processRazorpayWebhook({
    pool: { async connect() { throw new Error("database must not be touched"); } },
    rawBody, signature, eventId: "evt_invalid_refund", secret,
  });
  assert.equal(result.status, 400);
});
