import express from "express";
import helmet from "helmet";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { verifyCheckoutSignature, isAllowedBrowserOrigin } from "./security.js";
import { processRazorpayWebhook } from "./webhook-processor.js";
import { createRazorpayProvider } from "./razorpay-provider.js";
import { createOrderHandler } from "./order-handler.js";
import { resolveDonationPolicy, resolveSponsorDayTerms, resolveFlexibleDonationTerms } from "./donation-policy.js";
import { buildSponsorDaySubmission, buildFlexibleDonationSubmission } from "./donation-submission.js";
import { createPublicDonationRequest } from "./public-donation-writer.js";
import { createPublicRefundRequest } from "./public-refund-request-writer.js";
import { hashRefundCapability } from "./refund-capability.js";
import { createCheckoutVerificationDatabaseApi } from "./database/checkout-verification-api.js";

const { Pool } = pg;

export const environmentSchema = z.object({
  PORT: z.coerce.number().int().positive().default(10000),
  DATABASE_URL: z.string().min(1),
  WEBHOOK_DATABASE_URL: z.string().min(1),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),
  PUBLIC_SITE_ORIGIN: z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:"
        && url.origin === value
        && !url.username
        && !url.password;
    } catch {
      return false;
    }
  }, "PUBLIC_SITE_ORIGIN must be an exact HTTPS origin without credentials, path, query or fragment."),
  PFA_DONATION_POLICY_JSON: z.string().max(50000).optional(),
});

export function createRazorpayPaymentFetcher({ keyId, keySecret, fetchImpl = fetch }) {
  if (typeof keyId !== "string" || !keyId || typeof keySecret !== "string" || !keySecret) {
    throw new TypeError("Razorpay API credentials are required.");
  }
  return async function fetchPayment(paymentId) {
    const authorization = Buffer.from(keyId + ":" + keySecret).toString("base64");
    const response = await fetchImpl("https://api.razorpay.com/v1/payments/" + encodeURIComponent(paymentId), {
      method: "GET",
      headers: { Authorization: "Basic " + authorization, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error("Payment provider request failed.");
      error.status = 502;
      throw error;
    }
    if (!payload || typeof payload !== "object") throw new Error("Razorpay returned an invalid payment response.");
    return payload;
  };
}

/**
 * Build the HTTP application with explicit dependencies so every public route
 * can be exercised without opening a production database or calling Razorpay.
 */
export function createApp({
  config = null,
  pool = null,
  webhookPool = null,
  orderProvider = null,
  paymentFetcher = null,
  orderHandler = null,
  donationPolicyRaw = null,
  donationRequestWriter = createPublicDonationRequest,
  refundRequestWriter = createPublicRefundRequest,
  checkoutVerificationLookup = null,
  webhookProcessor = processRazorpayWebhook,
  rateLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }),
  refundRateLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip) + ":" + (hashRefundCapability(req.body?.refundCapability) ?? "invalid"),
  }),
} = {}) {
  const app = express();
  const getCheckoutVerificationRecord = checkoutVerificationLookup
    ?? (pool ? createCheckoutVerificationDatabaseApi({ pool }) : async () => null);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use("/api/", rateLimiter);

  const jsonParser = express.json({ limit: "32kb" });
  const checkoutSchema = z.object({
    paymentTransactionId: z.string().uuid(),
    razorpay_order_id: z.string().min(1).max(80),
    razorpay_payment_id: z.string().min(1).max(80),
    razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
  }).strict();

  function requireConfig(_req, res, next) {
    if (!config || !pool) return res.status(503).json({ error: "Payment service is not configured." });
    next();
  }

  function enforceBrowserOrigin(req, res, next) {
    const allowedOrigin = new URL(config.PUBLIC_SITE_ORIGIN).origin;
    const requestOrigin = req.get("origin");
    if (!isAllowedBrowserOrigin(requestOrigin, config.PUBLIC_SITE_ORIGIN)) {
      return res.status(403).json({ error: "Origin not allowed." });
    }
    res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Idempotency-Key");
      return res.status(204).end();
    }
    next();
  }

  app.get("/health", (_req, res) => res.json({ ok: true, service: "pfa-little-bowl-payments" }));

  // Render readiness is stricter than liveness: only report ready when the
  // backend has configuration and can reach its database.
  app.get("/ready", async (_req, res) => {
    if (!config || !pool || !webhookPool) {
      return res.status(503).json({ ok: false, ready: false });
    }
    try {
      await Promise.all([pool.query("SELECT 1"), webhookPool.query("SELECT 1")]);
      return res.json({ ok: true, ready: true });
    } catch (error) {
      // Log only a non-sensitive PostgreSQL error code/name for staging diagnosis.
      console.error("database_readiness_failed", {
        name: error?.name ?? "Error",
        code: typeof error?.code === "string" ? error.code : "unknown",
      });
      return res.status(503).json({ ok: false, ready: false });
    }
  });

  app.use("/api/donations/requests", requireConfig, enforceBrowserOrigin);
  app.use("/api/donations/refund-requests", requireConfig, enforceBrowserOrigin);
  app.use("/api/payments/orders", requireConfig, enforceBrowserOrigin);
  app.use("/api/payments/verify", requireConfig, enforceBrowserOrigin);

  const handleOrder = orderHandler ?? createOrderHandler({
    pool,
    provider: orderProvider,
    keyId: config?.RAZORPAY_KEY_ID,
    orderPolicy: { minimumOnlineAmountPaise: 100 },
  });

  app.use("/api/donations/policy", requireConfig, enforceBrowserOrigin);

  app.get("/api/donations/policy", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const activePolicy = resolveDonationPolicy(donationPolicyRaw, new Date());
    if (!activePolicy.enabled) {
      return res.status(503).json({ error: "Donation intake is not currently available." });
    }
    const policy = activePolicy.policy;
    return res.json({
      policyVersion: policy.version,
      privacyNotice: {
        version: policy.privacyNoticeVersion,
        text: policy.privacyNoticeText,
      },
      contactFields: policy.contactFields,
      consentRules: policy.consentRules,
      sponsorDay: resolveSponsorDayTerms(policy),
      flexibleDonation: resolveFlexibleDonationTerms(policy),
    });
  });

  app.post("/api/donations/requests", jsonParser, async (req, res, next) => {
    const envelope = z.object({
      requestType: z.enum(["sponsor_day", "flexible_donation"]),
    }).passthrough().safeParse(req.body);
    if (!envelope.success) return res.status(400).json({ error: "Invalid donation request." });

    const { requestType, ...submissionInput } = envelope.data;
    const activePolicy = resolveDonationPolicy(donationPolicyRaw, new Date());
    if (!activePolicy.enabled) {
      return res.status(503).json({ error: "Donation intake is not currently available." });
    }

    const idempotencyKey = req.get("idempotency-key");
    if (typeof idempotencyKey !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return res.status(400).json({ error: "A valid donation request idempotency key is required." });
    }

    const submission = requestType === "sponsor_day"
      ? buildSponsorDaySubmission(submissionInput, activePolicy.policy)
      : buildFlexibleDonationSubmission(submissionInput, activePolicy.policy);
    if (!submission.ok) {
      return res.status(submission.status).json({
        error: submission.status === 503
          ? "This donation option is not currently available."
          : "Donation request details are invalid.",
      });
    }

    try {
      const created = await donationRequestWriter({ pool, requestType, submission, idempotencyKey });
      if (!created?.ok || !created.requestId) {
        return res.status(500).json({ error: "Donation request could not be created." });
      }
      return res.status(201).json({
        requestId: created.requestId,
        requestType,
        status: "pending",
      });
    } catch (error) {
      if (error.code === "22023") {
        return res.status(409).json({ error: "This donation request key was already used with different details. Please review the form and submit again." });
      }
      next(error);
    }
  });

  app.post("/api/donations/refund-requests", jsonParser, refundRateLimiter, async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const parsed = z.object({ refundCapability: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Refund request could not be processed." });
    const idempotencyKey = req.get("idempotency-key");
    if (typeof idempotencyKey !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      return res.status(400).json({ error: "Refund request could not be processed." });
    }
    try {
      const result = await refundRequestWriter({
        pool,
        refundCapability: parsed.data.refundCapability,
        idempotencyKey,
      });
      if (!result?.ok) {
        return res.status(409).json({ error: "Refund request could not be processed. Please contact PFA support." });
      }
      return res.status(202).json({ status: "refund_request_received" });
    } catch (error) { next(error); }
  });

  app.post("/api/payments/orders", jsonParser, (req, res, next) => handleOrder(req, res, next));

  app.post("/api/payments/verify", jsonParser, async (req, res, next) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid payment verification request." });
    const { paymentTransactionId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;
    try {
      const stored = await getCheckoutVerificationRecord(paymentTransactionId);
      if (!stored || stored.orderId !== razorpay_order_id) {
        return res.status(400).json({ error: "Payment order does not match." });
      }
      if (!verifyCheckoutSignature({
        orderId: stored.orderId,
        paymentId: razorpay_payment_id,
        signature: razorpay_signature,
        secret: config.RAZORPAY_KEY_SECRET,
      })) {
        return res.status(400).json({ error: "Payment signature verification failed." });
      }
      const payment = await paymentFetcher(razorpay_payment_id);
      if (payment.id !== razorpay_payment_id
          || payment.order_id !== razorpay_order_id
          || payment.amount !== stored.amountPaise
          || payment.currency !== stored.currency
          || payment.status !== "captured") {
        return res.status(409).json({
          status: "verification_pending",
          message: "Provider has not confirmed a matching captured payment yet.",
        });
      }
      // The verified webhook is the authoritative ledger update.
      return res.json({
        status: "signature_verified",
        paymentTransactionId,
        message: "Signature is valid. Awaiting the verified Razorpay webhook to finalise the donation.",
      });
    } catch (error) { next(error); }
  });

  app.post("/api/payments/webhook", (req, res, next) => {
    if (!config || !webhookPool) return res.status(503).json({ error: "Payment service is not configured." });
    next();
  }, express.raw({ type: "application/json", limit: "256kb" }), async (req, res, next) => {
    try {
      const result = await webhookProcessor({
        pool: webhookPool,
        rawBody: req.body,
        signature: req.get("x-razorpay-signature"),
        eventId: req.get("x-razorpay-event-id"),
        secret: config.RAZORPAY_WEBHOOK_SECRET,
      });
      return res.status(result.status).send(result.body);
    } catch (error) { next(error); }
  });

  app.use((error, _req, res, _next) => {
    console.error("request_failed", { status: error.status || 500 });
    res.status(error.status || 500).json({ error: error.status ? error.message : "Internal server error." });
  });

  return app;
}

export function buildRuntime({ env = process.env, fetchImpl = fetch } = {}) {
  const parsed = environmentSchema.safeParse(env);
  if (!parsed.success) return { config: null, pool: null, webhookPool: null, app: createApp() };
  const config = parsed.data;
  const poolOptions = {
    ssl: {
      ca: readFileSync(fileURLToPath(new URL("../certs/prod-ca-2021.crt", import.meta.url)), "utf8"),
      rejectUnauthorized: true,
    },
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  };
  const pool = new Pool({
    ...poolOptions,
    connectionString: config.DATABASE_URL,
  });
  const webhookPool = new Pool({
    ...poolOptions,
    connectionString: config.WEBHOOK_DATABASE_URL,
  });
  /* legacy single-pool configuration removed: both identities are mandatory. */
  const unusedPoolMarker = null;
  const orderProvider = createRazorpayProvider({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  const paymentFetcher = createRazorpayPaymentFetcher({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  return {
    config,
    pool,
    webhookPool,
    app: createApp({ config, pool, webhookPool, orderProvider, paymentFetcher, donationPolicyRaw: config.PFA_DONATION_POLICY_JSON ?? null }),
  };
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectExecution) {
  const runtime = buildRuntime();
  if (runtime.config) {
    runtime.app.listen(runtime.config.PORT, "0.0.0.0", () => {
      console.log("PFA payment service listening on", runtime.config.PORT);
    });
  } else {
    console.error("Missing or invalid backend environment configuration; server not started.");
    process.exitCode = 1;
  }
}

export const app = createApp();
    ssl: {
      ca: readFileSync(fileURLToPath(new URL("../certs/prod-ca-2021.crt", import.meta.url)), "utf8"),
      rejectUnauthorized: true,
    },
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });
  const orderProvider = createRazorpayProvider({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  const paymentFetcher = createRazorpayPaymentFetcher({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  return {
    config,
    pool,
    app: createApp({ config, pool, orderProvider, paymentFetcher, donationPolicyRaw: config.PFA_DONATION_POLICY_JSON ?? null }),
  };
}

const isDirectExecution = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectExecution) {
  const runtime = buildRuntime();
  if (runtime.config) {
    runtime.app.listen(runtime.config.PORT, "0.0.0.0", () => {
      console.log("PFA payment service listening on", runtime.config.PORT);
    });
  } else {
    console.error("Missing or invalid backend environment configuration; server not started.");
    process.exitCode = 1;
  }
}

export const app = createApp();
