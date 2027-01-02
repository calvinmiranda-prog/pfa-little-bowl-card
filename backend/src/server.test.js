import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createApp, createRazorpayPaymentFetcher, connectionStringWithoutSslOptions, environmentSchema } from "./server.js";

const ORIGIN = "https://littlebowl.pfa.sunfleurs.com";
const CONFIG = {
  PORT: 10000,
  DATABASE_URL: "postgres://public-api-unused",
  WEBHOOK_DATABASE_URL: "postgres://webhook-unused",
  RAZORPAY_KEY_ID: "rzp_test_key",
  RAZORPAY_KEY_SECRET: "checkout-secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
  PUBLIC_SITE_ORIGIN: ORIGIN,
};
const WEBHOOK_POOL = { query: async () => ({ rows: [{ "?column?": 1 }] }) };
const PAYMENT_TX_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "order_test123";
const PAYMENT_ID = "pay_test123";
const signature = createHmac("sha256", CONFIG.RAZORPAY_KEY_SECRET)
  .update(ORDER_ID + "|" + PAYMENT_ID).digest("hex");

async function withServer(app, run) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  try { return await run("http://127.0.0.1:" + address.port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
const noRateLimit = (_req, _res, next) => next();
const fakePool = {
  async query(sql) {
    if (sql.includes("pfa_get_razorpay_checkout_verification")) {
      return { rowCount: 1, rows: [{ result: { found: true, orderId: ORDER_ID, amountPaise: 250000, currency: "INR", status: "pending" } }] };
    }
    return { rowCount: 1, rows: [{ id: PAYMENT_TX_ID, gateway_order_id: ORDER_ID, amount_paise: 250000, currency: "INR", status: "pending" }] };
  },
};

test("health endpoint is available without payment secrets and exposes no environment", async () => {
  const app = createApp({ rateLimiter: noRateLimit });
  assert.equal(app.get("trust proxy"), 1);
  await withServer(app, async (base) => {
    const response = await fetch(base + "/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: "pfa-little-bowl-payments" });
    assert.equal(response.headers.get("x-powered-by"), null);
  });
});

test("donation policy endpoint enforces exact browser origin and returns CORS headers", async () => {
  const app = createApp({ config: CONFIG, pool: fakePool, rateLimiter: noRateLimit });
  await withServer(app, async (base) => {
    const denied = await fetch(base + "/api/donations/policy", {
      headers: { Origin: "https://attacker.example" },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("access-control-allow-origin"), null);

    const allowed = await fetch(base + "/api/donations/policy", {
      headers: { Origin: ORIGIN },
    });
    assert.equal(allowed.status, 503);
    assert.equal(allowed.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal(allowed.headers.get("cache-control"), "no-store");
  });
});

test("payment routes fail closed when configuration or database is missing", async () => {
  await withServer(createApp({ rateLimiter: noRateLimit }), async (base) => {
    const response = await fetch(base + "/api/payments/orders", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ requestType: "sponsor_day", requestId: PAYMENT_TX_ID }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Payment service is not configured." });
  });
});

test("browser payment endpoints reject foreign origins", async () => {
  const app = createApp({ config: CONFIG, pool: fakePool, orderHandler: (_req, res) => res.json({ ok: true }), rateLimiter: noRateLimit });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/orders", {
      method: "POST", headers: { Origin: "https://attacker.example", "Content-Type": "application/json" }, body: "{}",
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "Origin not allowed." });
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });
});

test("allowed browser preflight returns the exact origin and required headers", async () => {
  const app = createApp({ config: CONFIG, pool: fakePool, rateLimiter: noRateLimit });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/orders", {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,idempotency-key" },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
    assert.match(response.headers.get("access-control-allow-headers"), /Idempotency-Key/i);
  });
});

test("order route parses JSON and forwards the idempotency key to the handler", async () => {
  let captured;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    orderHandler(req, res) {
      captured = { body: req.body, key: req.get("idempotency-key") };
      res.status(201).json({ orderId: "order_created" });
    },
  });
  await withServer(app, async (base) => {
    const body = { requestType: "sponsor_day", requestId: PAYMENT_TX_ID };
    const response = await fetch(base + "/api/payments/orders", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "k".repeat(43) },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { orderId: "order_created" });
    assert.deepEqual(captured, { body, key: "k".repeat(43) });
  });
});

test("checkout verification validates signature, stored order, and captured provider amount", async () => {
  let fetched = 0;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    checkoutVerificationLookup: async () => ({ orderId: ORDER_ID, amountPaise: 250000, currency: "INR", status: "pending" }),
    paymentFetcher: async () => { fetched += 1; return { id: PAYMENT_ID, order_id: ORDER_ID, amount: 250000, currency: "INR", status: "captured" }; },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/verify", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ paymentTransactionId: PAYMENT_TX_ID, razorpay_order_id: ORDER_ID, razorpay_payment_id: PAYMENT_ID, razorpay_signature: signature }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "signature_verified");
    assert.equal(fetched, 1);
  });
});

test("checkout verification rejects invalid signatures before provider lookup", async () => {
  let fetched = 0;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    checkoutVerificationLookup: async () => ({ orderId: ORDER_ID, amountPaise: 250000, currency: "INR", status: "pending" }),
    paymentFetcher: async () => { fetched += 1; throw new Error("must not be called"); },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/verify", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ paymentTransactionId: PAYMENT_TX_ID, razorpay_order_id: ORDER_ID, razorpay_payment_id: PAYMENT_ID, razorpay_signature: "0".repeat(64) }),
    });
    assert.equal(response.status, 400);
    assert.equal(fetched, 0);
  });
});

test("checkout verification does not report success for an uncaptured or mismatched provider payment", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    checkoutVerificationLookup: async () => ({ orderId: ORDER_ID, amountPaise: 250000, currency: "INR", status: "pending" }),
    paymentFetcher: async () => ({ id: PAYMENT_ID, order_id: ORDER_ID, amount: 250000, currency: "INR", status: "authorized" }),
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/verify", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ paymentTransactionId: PAYMENT_TX_ID, razorpay_order_id: ORDER_ID, razorpay_payment_id: PAYMENT_ID, razorpay_signature: signature }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).status, "verification_pending");
  });
});

test("checkout verification rejects a provider response for a different payment ID", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    checkoutVerificationLookup: async () => ({ orderId: ORDER_ID, amountPaise: 250000, currency: "INR", status: "pending" }),
    paymentFetcher: async () => ({ id: "pay_someone_else", order_id: ORDER_ID, amount: 250000, currency: "INR", status: "captured" }),
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/verify", {
      method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ paymentTransactionId: PAYMENT_TX_ID, razorpay_order_id: ORDER_ID, razorpay_payment_id: PAYMENT_ID, razorpay_signature: signature }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).status, "verification_pending");
  });
});

test("webhook route passes exact raw bytes and signature headers to processor", async () => {
  const rawBody = Buffer.from('{ "event" : "order.paid", "value": 7 }');
  let received;
  const app = createApp({
    config: CONFIG, pool: fakePool, webhookPool: WEBHOOK_POOL, rateLimiter: noRateLimit,
    webhookProcessor: async (args) => {
      received = args;
      return { status: 200, body: "Webhook processed" };
    },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/payments/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-razorpay-signature": "a".repeat(64), "x-razorpay-event-id": "evt_test" },
      body: rawBody,
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "Webhook processed");
    assert.deepEqual(received.rawBody, rawBody);
    assert.equal(received.signature, "a".repeat(64));
    assert.equal(received.eventId, "evt_test");
    assert.equal(received.secret, CONFIG.RAZORPAY_WEBHOOK_SECRET);
    assert.equal(received.pool, WEBHOOK_POOL);
    assert.notEqual(received.pool, fakePool);
  });
});

test("Razorpay payment fetcher encodes the payment ID and uses server-side Basic auth", async () => {
  let request;
  const fetchPayment = createRazorpayPaymentFetcher({
    keyId: "rzp_test_key", keySecret: "secret",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ id: "pay/a" }) };
    },
  });
  const result = await fetchPayment("pay/a");
  assert.deepEqual(result, { id: "pay/a" });
  assert.equal(request.url, "https://api.razorpay.com/v1/payments/pay%2Fa");
  assert.equal(request.options.headers.Authorization, "Basic " + Buffer.from("rzp_test_key:secret").toString("base64"));
});

test("environment schema does not require a separate PFA donation minimum", () => {
  const base = {
    DATABASE_URL: "postgres://pfa:secret@localhost:5432/pfa",
    WEBHOOK_DATABASE_URL: "postgres://pfa_webhook:secret@localhost:5432/pfa",
    RAZORPAY_KEY_ID: "rzp_test_key",
    RAZORPAY_KEY_SECRET: "secret",
    RAZORPAY_WEBHOOK_SECRET: "webhook",
    PUBLIC_SITE_ORIGIN: ORIGIN,
  };
  const valid = environmentSchema.safeParse(base);
  assert.equal(valid.success, true);

  for (const invalidOrigin of [
    "http://littlebowl.pfa.sunfleurs.com",
    "https://littlebowl.pfa.sunfleurs.com/donate",
    "https://littlebowl.pfa.sunfleurs.com?preview=1",
    "https://user:pass@littlebowl.pfa.sunfleurs.com",
  ]) {
    const parsed = environmentSchema.safeParse({ ...base, PUBLIC_SITE_ORIGIN: invalidOrigin });
    assert.equal(parsed.success, false, invalidOrigin + " must not be accepted as a browser origin");
  }
});

const TEST_DONATION_POLICY = {
  version: "ci-policy-1",
  privacyNoticeVersion: "ci-privacy-1",
  privacyNoticeText: "CI-only privacy notice. No real donor data is collected.",
  effectiveAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2027-12-28T00:00:00.000Z",
  retentionScheduleId: "ci-retention-1",
  retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
  contactFields: { donorNameRequired: true, phone: "optional", email: "optional" },
  consentRules: [{
    purpose: "receipt", channel: "email", wordingVersion: "receipt-v1",
    wording: "CI-only receipt wording.", required: false,
  }],
  sponsorDay: {
    enabled: true,
    allowedCategories: ["memorial", "birthday", "anniversary", "general"],
    maxMessageLength: 12000, maxMessageWords: 300,
  },
  flexibleDonation: {
    enabled: true, maxPurposeLength: 200, maxMessageLength: 12000, maxMessageWords: 300,
  },
};

test("public donation intake is disabled without an active approved policy", async () => {
  const app = createApp({ config: CONFIG, pool: fakePool, rateLimiter: noRateLimit });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        requestType: "sponsor_day", sponsorshipDate: "2027-01-10",
        donorName: "Test", dedicationCategory: "general", privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
      }),
    });
    assert.equal(response.status, 503);
  });
});

test("public donation intake accepts donor-entered sponsor amount and returns no donor data", async () => {
  let captured;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    donationPolicyRaw: JSON.stringify(TEST_DONATION_POLICY),
    donationRequestWriter: async (args) => {
      captured = args;
      return { ok: true, requestId: "d7a2b0b8-bf2c-4a82-a6f8-3a6c4e1c4f16" };
    },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({
        requestType: "sponsor_day", sponsorshipDate: "2027-01-10", amountPaise: 37500,
        donorName: "Test Donor", phone: "9999999999",
        dedicationCategory: "birthday", privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
      }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body, {
      requestId: "d7a2b0b8-bf2c-4a82-a6f8-3a6c4e1c4f16",
      requestType: "sponsor_day", status: "pending",
    });
    assert.equal(JSON.stringify(body).includes("Test Donor"), false);
    assert.equal(captured.idempotencyKey, "22222222-2222-4222-8222-222222222222");
    assert.equal(captured.submission.request.amountPaise, 37500);
    assert.equal(captured.submission.request.policyVersion, "ci-policy-1");
    assert.equal(captured.submission.request.privacyNoticeAccepted, true);
    assert.equal(captured.submission.refundCapability, "A".repeat(43));
  });
});

test("sponsor dedication message enforces a true 300-word limit", async () => {
  const submit = async (message) => {
    const app = createApp({
      config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
      donationPolicyRaw: JSON.stringify(TEST_DONATION_POLICY),
      donationRequestWriter: async () => ({ ok: true, requestId: "d7a2b0b8-bf2c-4a82-a6f8-3a6c4e1c4f16" }),
    });
    return withServer(app, async (base) => fetch(base + "/api/donations/requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "44444444-4444-4444-8444-444444444444" },
      body: JSON.stringify({
        requestType: "sponsor_day", sponsorshipDate: "2027-01-10", amountPaise: 100,
        donorName: "Test Donor", dedicationCategory: "general", dedicationMessage: message,
        privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
      }),
    }));
  };
  const accepted = await submit(Array(300).fill("word").join(" "));
  assert.equal(accepted.status, 201);
  const rejected = await submit(Array(301).fill("word").join(" "));
  assert.equal(rejected.status, 400);
});

test("public donation intake requires a UUID idempotency key", async () => {
  let writerCalls = 0;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    donationPolicyRaw: JSON.stringify(TEST_DONATION_POLICY),
    donationRequestWriter: async () => { writerCalls++; return { ok: true, requestId: "x" }; },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({
        requestType: "sponsor_day", sponsorshipDate: "2027-01-10",
        donorName: "Test Donor", dedicationCategory: "birthday", privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
      }),
    });
    assert.equal(response.status, 400);
    assert.equal(writerCalls, 0);
  });
});

test("public donation intake rejects below-gateway-minimum amount and unsupported currency", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    donationPolicyRaw: JSON.stringify(TEST_DONATION_POLICY),
    donationRequestWriter: async () => { throw new Error("writer must not run"); },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "33333333-3333-4333-8333-333333333333" },
      body: JSON.stringify({
        requestType: "sponsor_day", sponsorshipDate: "2027-01-10",
        donorName: "Test Donor", dedicationCategory: "birthday",
        privacyNoticeAccepted: true, refundCapability: "A".repeat(43), amountPaise: 1, currency: "USD",
      }),
    });
    assert.equal(response.status, 400);
  });
});

test("public policy endpoint fails closed when no approved policy is configured", async () => {
  const app = createApp({ config: CONFIG, pool: fakePool, rateLimiter: noRateLimit });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/policy", { headers: { Origin: ORIGIN } });
    assert.equal(response.status, 503);
  });
});

test("public policy endpoint returns approved terms and privacy wording only", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    donationPolicyRaw: JSON.stringify(TEST_DONATION_POLICY),
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/policy", { headers: { Origin: ORIGIN } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.policyVersion, "ci-policy-1");
    assert.equal(body.privacyNotice.version, "ci-privacy-1");
    assert.equal(body.privacyNotice.text, TEST_DONATION_POLICY.privacyNoticeText);
    assert.equal(body.sponsorDay.minimumAmountPaise, 100);
    assert.equal(body.sponsorDay.currency, "INR");
    assert.equal(body.flexibleDonation.minimumAmountPaise, 100);
    assert.equal(JSON.stringify(body).includes("retentionScheduleId"), false);
  });
});


test("public donor refund route accepts only capability and idempotency key, returns no ledger identifiers", async () => {
  const capability = Buffer.alloc(32, 7).toString("base64url");
  let received;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    refundRequestWriter: async (args) => { received = args; return { ok: true, createdNow: true }; },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/refund-requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({ refundCapability: capability }),
    });
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { status: "refund_request_received" });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(received.pool, fakePool);
    assert.equal(received.refundCapability, capability);
    assert.equal(received.idempotencyKey, "22222222-2222-4222-8222-222222222222");
  });
});

test("public donor refund route rejects extra payment, amount, reason or identity fields", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    refundRequestWriter: async () => { throw new Error("must not call writer"); },
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/refund-requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({
        refundCapability: Buffer.alloc(32).toString("base64url"),
        paymentTransactionId: PAYMENT_TX_ID,
        amountPaise: 1,
        reason: "required by user",
      }),
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Refund request could not be processed." });
  });
});

test("public donor refund route rejects foreign origins and malformed bearer codes", async () => {
  let calls = 0;
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    refundRequestWriter: async () => { calls += 1; return { ok: true }; },
  });
  await withServer(app, async (base) => {
    const denied = await fetch(base + "/api/donations/refund-requests", {
      method: "POST",
      headers: { Origin: "https://attacker.example", "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({ refundCapability: Buffer.alloc(32).toString("base64url") }),
    });
    assert.equal(denied.status, 403);
    const malformed = await fetch(base + "/api/donations/refund-requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({ refundCapability: "not-a-capability" }),
    });
    assert.equal(malformed.status, 400);
    assert.equal(calls, 0);
  });
});

test("public donor refund route hides capability lookup and payment eligibility failures", async () => {
  const app = createApp({
    config: CONFIG, pool: fakePool, rateLimiter: noRateLimit,
    refundRequestWriter: async () => ({ ok: false, reason: "capability_not_found" }),
  });
  await withServer(app, async (base) => {
    const response = await fetch(base + "/api/donations/refund-requests", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "Idempotency-Key": "22222222-2222-4222-8222-222222222222" },
      body: JSON.stringify({ refundCapability: Buffer.alloc(32).toString("base64url") }),
    });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "Refund request could not be processed. Please contact PFA support." });
  });
});


test("database connection strings cannot override explicit verified TLS settings", () => {
  const input = "postgresql://user:pass@db.example:5432/postgres?sslmode=require&sslrootcert=%2Ftmp%2Fother-ca.crt&application_name=pfa-staging";
  const output = new URL(connectionStringWithoutSslOptions(input));
  assert.equal(output.searchParams.has("sslmode"), false);
  assert.equal(output.searchParams.has("sslrootcert"), false);
  assert.equal(output.searchParams.get("application_name"), "pfa-staging");
  assert.equal(output.hostname, "db.example");
  assert.equal(output.username, "user");
  assert.equal(output.password, "pass");
});
