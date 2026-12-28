import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID, createHmac } from "node:crypto";
import { processRazorpayWebhook } from "./webhook-processor.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
test("Razorpay webhook verifies and completes payment under restricted runtime role", {
  skip: !databaseUrl,
}, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const runtime = {
    async connect() {
      const client = await admin.connect();
      await client.query("SET ROLE pfa_payment_runtime");
      return {
        query: (...args) => client.query(...args),
        release: async () => { await client.query("RESET ROLE"); client.release(); },
      };
    },
  };
  const requestId = randomUUID();
  const paymentId = randomUUID();
  const attemptId = randomUUID();
  const orderId = "order_" + randomUUID().replaceAll("-", "");
  const paymentProviderId = "pay_" + randomUUID().replaceAll("-", "");
  const eventId = "evt_" + randomUUID().replaceAll("-", "");
  const secret = "ci-webhook-secret";
  const rawBody = Buffer.from(JSON.stringify({
    event: "order.paid",
    payload: {
      order: { entity: { id: orderId, amount: 125000, currency: "INR" } },
      payment: { entity: { id: paymentProviderId, order_id: orderId, amount: 125000, currency: "INR", status: "captured" } },
    },
  }));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");
  try {
    await admin.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Webhook Test', 'general', 125000, 'INR')",
      [requestId],
    );
    await admin.query(
      "INSERT INTO public.payment_transactions (id, sponsor_day_request_id, gateway, gateway_order_id, amount_paise, currency, status, payment_method) VALUES ($1, $2, 'razorpay', $3, 125000, 'INR', 'pending', 'online')",
      [paymentId, requestId, orderId],
    );
    await admin.query(
      `INSERT INTO public.payment_order_attempts
       (id, request_type, request_id, idempotency_key_hash, payment_transaction_id,
        amount_paise, currency, provider_receipt, provider_order_id, state)
       VALUES ($1, 'sponsor_day', $2, decode(repeat('ab', 32), 'hex'), $3,
               125000, 'INR', $4, $5, 'created')`,
      [attemptId, requestId, paymentId, "pfa_" + randomUUID().replaceAll("-", ""), orderId],
    );

    const args = { pool: runtime, rawBody, signature, eventId, secret };

    // A valid webhook arriving before its order mapping exists must be
    // retryable: return 503 and roll back the dedupe row.
    const earlyOrderId = "order_early_" + randomUUID().replaceAll("-", "");
    // Replace both occurrences so order.entity.id and payment.entity.order_id
    // still agree, keeping the test webhook cryptographically and structurally valid.
    const earlyBody = Buffer.from(rawBody.toString().replaceAll(orderId, earlyOrderId));
    const earlyEventId = "evt_early_" + randomUUID();
    const earlySignature = createHmac("sha256", secret).update(earlyBody).digest("hex");
    const early = await processRazorpayWebhook({
      pool: runtime, rawBody: earlyBody, signature: earlySignature,
      eventId: earlyEventId, secret,
    });
    assert.equal(early.status, 503);
    const rolledBack = await admin.query(
      "SELECT id FROM public.webhook_events WHERE provider = 'razorpay' AND provider_event_id = $1",
      [earlyEventId],
    );
    assert.equal(rolledBack.rowCount, 0);

    const processed = await processRazorpayWebhook(args);
    assert.deepEqual(processed, { status: 200, body: "Webhook processed" });

    const stored = await admin.query(
      `SELECT p.status, p.gateway_payment_id, p.gateway_event_id,
              w.processing_status, a.state
         FROM public.payment_transactions p
         JOIN public.webhook_events w ON w.provider_event_id = $2
         JOIN public.payment_order_attempts a ON a.payment_transaction_id = p.id
        WHERE p.id = $1`,
      [paymentId, eventId],
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].status, "verified_paid");
    assert.equal(stored.rows[0].gateway_payment_id, paymentProviderId);
    assert.equal(stored.rows[0].gateway_event_id, eventId);
    assert.equal(stored.rows[0].processing_status, "processed");
    assert.equal(stored.rows[0].state, "completed");

    const duplicate = await processRazorpayWebhook(args);
    assert.deepEqual(duplicate, { status: 200, body: "Duplicate event acknowledged" });

    const missing = await processRazorpayWebhook({
      ...args,
      eventId: "evt_missing_" + randomUUID(),
      rawBody: Buffer.from(rawBody.toString().replace(orderId, "order_not_linked")),
      signature: "",
    });
    assert.equal(missing.status, 400); // altered body must fail signature verification
  } finally {
    await admin.end();
  }
});

test("webhook processor rejects invalid signatures before touching the database", async () => {
  const result = await processRazorpayWebhook({
    pool: { connect() { throw new Error("Database must not be reached"); } },
    rawBody: Buffer.from("{}"), signature: "00", eventId: "evt_invalid", secret: "secret",
  });
  assert.equal(result.status, 400);
});
