import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID, createHmac } from "node:crypto";
import { processRazorpayWebhook } from "./webhook-processor.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

test("valid signed webhook with amount differing from the PFA ledger is rejected without changing payment status", {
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
  const orderId = "order_" + randomUUID().replaceAll("-", "");
  const eventId = "evt_" + randomUUID().replaceAll("-", "");
  const secret = "ci-webhook-secret";
  // The provider event is internally consistent and correctly signed, but its
  // amount differs from the amount stored against this PFA order.
  const rawBody = Buffer.from(JSON.stringify({
    event: "order.paid",
    payload: {
      order: { entity: { id: orderId, amount: 124999, currency: "INR" } },
      payment: { entity: { id: "pay_" + randomUUID().replaceAll("-", ""), order_id: orderId, amount: 124999, currency: "INR", status: "captured" } },
    },
  }));
  const signature = createHmac("sha256", secret).update(rawBody).digest("hex");

  try {
    await admin.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Ledger Mismatch Test', 'general', 125000, 'INR')",
      [requestId],
    );
    await admin.query(
      "INSERT INTO public.payment_transactions (id, sponsor_day_request_id, gateway, gateway_order_id, amount_paise, currency, status, payment_method) VALUES ($1, $2, 'razorpay', $3, 125000, 'INR', 'pending', 'online')",
      [paymentId, requestId, orderId],
    );

    const result = await processRazorpayWebhook({
      pool: runtime, rawBody, signature, eventId, secret,
    });
    assert.deepEqual(result, {
      status: 200,
      body: "Payment event did not match an open PFA order",
    });

    const stored = await admin.query(
      "SELECT status, amount_paise FROM public.payment_transactions WHERE id = $1",
      [paymentId],
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].status, "pending");
    assert.equal(Number(stored.rows[0].amount_paise), 125000);

    const event = await admin.query(
      "SELECT processing_status FROM public.webhook_events WHERE provider = 'razorpay' AND provider_event_id = $1",
      [eventId],
    );
    assert.equal(event.rowCount, 1);
    assert.equal(event.rows[0].processing_status, "rejected");
  } finally {
    await admin.end();
  }
});
