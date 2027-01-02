import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID, createHmac } from "node:crypto";
import { processRazorpayWebhook } from "./webhook-processor.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("amount-mismatched signed webhook is recorded as rejected and never marks donation paid", {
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
  const orderId = "order_" + randomUUID().replaceAll("-", "");
  const eventId = "evt_" + randomUUID().replaceAll("-", "");
  const secret = "ci-webhook-secret";
  const rawBody = Buffer.from(JSON.stringify({
    event: "order.paid",
    payload: {
      order: { entity: { id: orderId, amount: 125000, currency: "INR" } },
      payment: { entity: { id: "pay_" + randomUUID().replaceAll("-", ""), order_id: orderId, amount: 124999, currency: "INR", status: "captured" } },
    },
  }));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");

  try {
    await admin.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Mismatch Test', 'general', 125000, 'INR')",
      [requestId],
    );
    await admin.query(
      "INSERT INTO public.payment_transactions (id, sponsor_day_request_id, gateway, gateway_order_id, amount_paise, currency, status, payment_method) VALUES ($1, $2, 'razorpay', $3, 125000, 'INR', 'pending', 'online')",
      [paymentId, requestId, orderId],
    );

    const result = await processRazorpayWebhook({
      pool: runtime, rawBody, signature, eventId, secret,
    });
    assert.deepEqual(result, { status: 400, body: "Invalid payment event" });

    const stored = await admin.query(
      "SELECT status FROM public.payment_transactions WHERE id = $1",
      [paymentId],
    );
    assert.equal(stored.rows[0].status, "pending");
    const event = await admin.query(
      "SELECT id FROM public.webhook_events WHERE provider = 'razorpay' AND provider_event_id = $1",
      [eventId],
    );
    assert.equal(event.rowCount, 0);
  } finally {
    await admin.end();
  }
});
