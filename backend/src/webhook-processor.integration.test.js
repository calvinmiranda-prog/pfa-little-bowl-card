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
      let roleSet = false;
      try {
        await client.query("SET ROLE pfa_webhook_api");
        roleSet = true;
        return {
          query: (...args) => client.query(...args),
          release: async () => {
            try {
              if (roleSet) await client.query("RESET ROLE");
            } finally {
              client.release();
            }
          },
        };
      } catch (error) {
        client.release();
        throw error;
      }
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
    const earlyOrderId = "order_early" + randomUUID().replaceAll("-", "");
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

    // A different event carrying the same captured payment is an idempotent replay.
    const replayEventId = "evt_replay_" + randomUUID().replaceAll("-", "");
    const replaySignature = createHmac("sha256", secret).update(rawBody).digest("hex");
    const replay = await processRazorpayWebhook({
      ...args, eventId: replayEventId, signature: replaySignature,
    });
    assert.deepEqual(replay, { status: 200, body: "Payment already verified" });

    // A second captured payment for the same order is a reconciliation incident,
    // not a duplicate. Preserve both provider IDs and never replace the ledger ID.
    const conflictingPaymentId = "pay_" + randomUUID().replaceAll("-", "");
    const conflictingBody = Buffer.from(JSON.stringify({
      event: "order.paid",
      payload: {
        order: { entity: { id: orderId, amount: 125000, currency: "INR" } },
        payment: { entity: { id: conflictingPaymentId, order_id: orderId, amount: 125000, currency: "INR", status: "captured" } },
      },
    }));
    const conflictingEventId = "evt_conflict_" + randomUUID().replaceAll("-", "");
    const conflictingSignature = createHmac("sha256", secret).update(conflictingBody).digest("hex");
    const conflict = await processRazorpayWebhook({
      ...args, rawBody: conflictingBody, signature: conflictingSignature, eventId: conflictingEventId,
    });
    assert.deepEqual(conflict, {
      status: 200,
      body: "Conflicting captured payment recorded; manual reconciliation required",
    });
    const incident = await admin.query(
      "SELECT processing_status, payload_redacted FROM public.webhook_events WHERE provider = 'razorpay' AND provider_event_id = $1",
      [conflictingEventId],
    );
    assert.equal(incident.rows[0].processing_status, "rejected");
    assert.equal(incident.rows[0].payload_redacted.existing_gateway_payment_id, paymentProviderId);
    assert.equal(incident.rows[0].payload_redacted.conflicting_gateway_payment_id, conflictingPaymentId);
    const dedicatedIncident = await admin.query(
      `SELECT provider_event_id, payment_transaction_id, gateway_order_id,
              original_gateway_payment_id, conflicting_gateway_payment_id,
              amount_paise, currency, status
         FROM public.payment_reconciliation_incidents
        WHERE provider = 'razorpay' AND conflicting_gateway_payment_id = $1`,
      [conflictingPaymentId],
    );
    assert.equal(dedicatedIncident.rowCount, 1);
    assert.equal(dedicatedIncident.rows[0].provider_event_id, conflictingEventId);
    assert.equal(dedicatedIncident.rows[0].payment_transaction_id, paymentId);
    assert.equal(dedicatedIncident.rows[0].gateway_order_id, orderId);
    assert.equal(dedicatedIncident.rows[0].original_gateway_payment_id, paymentProviderId);
    assert.equal(Number(dedicatedIncident.rows[0].amount_paise), 125000);
    assert.equal(dedicatedIncident.rows[0].currency, "INR");
    assert.equal(dedicatedIncident.rows[0].status, "open");

    // A distinct provider event repeating the same conflicting capture must
    // not create a second incident for the same provider payment ID.
    const conflictReplayEventId = "evt_conflict_replay_" + randomUUID().replaceAll("-", "");
    const conflictReplay = await processRazorpayWebhook({
      ...args, rawBody: conflictingBody, signature: conflictingSignature,
      eventId: conflictReplayEventId,
    });
    assert.deepEqual(conflictReplay, {
      status: 200,
      body: "Conflicting captured payment recorded; manual reconciliation required",
    });
    const incidentCount = await admin.query(
      `SELECT count(*)::int AS count
         FROM public.payment_reconciliation_incidents
        WHERE provider = 'razorpay' AND conflicting_gateway_payment_id = $1`,
      [conflictingPaymentId],
    );
    assert.equal(incidentCount.rows[0].count, 1);

    const ledgerAfterConflict = await admin.query(
      "SELECT gateway_payment_id, status FROM public.payment_transactions WHERE id = $1",
      [paymentId],
    );
    assert.equal(ledgerAfterConflict.rows[0].gateway_payment_id, paymentProviderId);
    assert.equal(ledgerAfterConflict.rows[0].status, "verified_paid");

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
