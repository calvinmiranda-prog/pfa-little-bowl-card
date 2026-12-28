import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pg from "pg";
import { z } from "zod";
import { verifyCheckoutSignature, isAllowedBrowserOrigin } from "./security.js";
import { processRazorpayWebhook } from "./webhook-processor.js";

const { Pool } = pg;
const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use("/api/", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }));

const env = z.object({
  PORT: z.coerce.number().int().positive().default(10000),
  DATABASE_URL: z.string().min(1),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),
  PUBLIC_SITE_ORIGIN: z.string().url(),
}).safeParse(process.env);

const pool = env.success ? new Pool({
  connectionString: env.data.DATABASE_URL,
  ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
  max: 5,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 5_000,
}) : null;

const jsonParser = express.json({ limit: "32kb" });
const orderSchema = z.object({
  requestType: z.enum(["sponsor_day", "flexible_donation"]),
  requestId: z.string().uuid(),
}).strict();
const checkoutSchema = z.object({
  paymentTransactionId: z.string().uuid(),
  razorpay_order_id: z.string().min(1).max(80),
  razorpay_payment_id: z.string().min(1).max(80),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/i),
}).strict();

function requireConfig(req, res, next) {
  if (!env.success || !pool) return res.status(503).json({ error: "Payment service is not configured." });
  next();
}
function enforceBrowserOrigin(req, res, next) {
  // Browser payment endpoints accept requests only from the explicitly
  // configured public donation site. Razorpay webhooks use a separate route.
  const allowedOrigin = new URL(env.data.PUBLIC_SITE_ORIGIN).origin;
  const requestOrigin = req.get("origin");
  if (!isAllowedBrowserOrigin(requestOrigin, env.data.PUBLIC_SITE_ORIGIN)) {
    return res.status(403).json({ error: "Origin not allowed." });
  }
  res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  next();
}
async function razorpay(path, body) {
  const auth = Buffer.from(env.data.RAZORPAY_KEY_ID + ":" + env.data.RAZORPAY_KEY_SECRET).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Basic " + auth, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error("Payment provider request failed");
    error.status = 502;
    throw error;
  }
  return payload;
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "pfa-little-bowl-payments" }));

app.use("/api/payments/orders", requireConfig, enforceBrowserOrigin);
app.use("/api/payments/verify", requireConfig, enforceBrowserOrigin);

app.post("/api/payments/orders", jsonParser, async (req, res, next) => {
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid order request." });
  const { requestType, requestId } = parsed.data;
  const table = requestType === "sponsor_day" ? "sponsor_day_requests" : "flexible_donation_requests";
  const fk = requestType === "sponsor_day" ? "sponsor_day_request_id" : "flexible_donation_request_id";
  const client = await pool.connect();
  let clientReleased = false;
  let transactionId;
  try {
    await client.query("BEGIN");
    const request = await client.query(
      `SELECT id, amount_paise, currency FROM public.${table} WHERE id = $1 FOR UPDATE`, [requestId]
    );
    if (!request.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Donation request not found." }); }
    const amount = Number(request.rows[0].amount_paise);
    if (!Number.isSafeInteger(amount) || amount < 10000 || request.rows[0].currency !== "INR") {
      await client.query("ROLLBACK"); return res.status(400).json({ error: "Donation amount or currency is not eligible for online checkout." });
    }
    const inserted = await client.query(
      `INSERT INTO public.payment_transactions (${fk}, gateway, amount_paise, currency, status, payment_method)
       VALUES ($1, 'razorpay', $2, 'INR', 'created', 'online') RETURNING id`,
      [requestId, amount]
    );
    transactionId = inserted.rows[0].id;
    await client.query("COMMIT");
    // Release the database connection before the external Razorpay call.
    // Otherwise concurrent requests can exhaust the small pool while each
    // waits for a second connection to persist its provider response.
    client.release();
    clientReleased = true;

    const order = await razorpay("/orders", {
      amount, currency: "INR", receipt: "pfa_" + transactionId.replaceAll("-", "").slice(0, 32),
      notes: { pfa_payment_transaction_id: transactionId, pfa_request_type: requestType, pfa_request_id: requestId },
    });
    await pool.query(
      "UPDATE public.payment_transactions SET gateway_order_id = $1, status = 'pending' WHERE id = $2 AND status = 'created'",
      [order.id, transactionId]
    );
    return res.status(201).json({
      paymentTransactionId: transactionId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: env.data.RAZORPAY_KEY_ID,
    });
  } catch (error) {
    if (!clientReleased) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    if (transactionId) {
      // A network timeout or a failed DB write does not prove Razorpay failed
      // to create the order. Preserve the attempt for reconciliation instead
      // of recording a false terminal failure.
      await pool.query("UPDATE public.payment_transactions SET status = 'verification_required' WHERE id = $1 AND status = 'created'", [transactionId]).catch(() => {});
    }
    next(error);
  } finally {
    if (!clientReleased) client.release();
  }
});

app.post("/api/payments/verify", jsonParser, async (req, res, next) => {
  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid payment verification request." });
  const { paymentTransactionId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;
  try {
    const stored = await pool.query(
      "SELECT id, gateway_order_id, amount_paise, currency, status FROM public.payment_transactions WHERE id = $1 AND gateway = 'razorpay'",
      [paymentTransactionId]
    );
    if (!stored.rowCount || stored.rows[0].gateway_order_id !== razorpay_order_id) return res.status(400).json({ error: "Payment order does not match." });
    if (!verifyCheckoutSignature({ orderId: stored.rows[0].gateway_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature, secret: env.data.RAZORPAY_KEY_SECRET })) {
      return res.status(400).json({ error: "Payment signature verification failed." });
    }
    const payment = await razorpay("/payments/" + encodeURIComponent(razorpay_payment_id));
    if (payment.order_id !== razorpay_order_id || payment.amount !== Number(stored.rows[0].amount_paise) || payment.currency !== stored.rows[0].currency || payment.status !== "captured") {
      return res.status(409).json({ status: "verification_pending", message: "Provider has not confirmed a matching captured payment yet." });
    }
    // The verified webhook is the authoritative ledger update. Checkout verification alone never marks a donation paid.
    return res.json({ status: "signature_verified", paymentTransactionId, message: "Signature is valid. Awaiting the verified Razorpay webhook to finalise the donation." });
  } catch (error) { next(error); }
});

app.post("/api/payments/webhook", requireConfig, express.raw({ type: "application/json", limit: "256kb" }), async (req, res, next) => {
  try {
    const result = await processRazorpayWebhook({
      pool,
      rawBody: req.body,
      signature: req.get("x-razorpay-signature"),
      eventId: req.get("x-razorpay-event-id"),
      secret: env.data.RAZORPAY_WEBHOOK_SECRET,
    });
    return res.status(result.status).send(result.body);
  } catch (error) { next(error); }
});

app.use((error, _req, res, _next) => {
  console.error("request_failed", { message: error.message, status: error.status || 500 });
  res.status(error.status || 500).json({ error: error.status ? error.message : "Internal server error." });
});

if (env.success) {
  app.listen(env.data.PORT, "0.0.0.0", () => console.log("PFA payment service listening on", env.data.PORT));
} else if (process.env.NODE_ENV !== "test") {
  console.error("Missing or invalid backend environment configuration; server not started.");
  process.exitCode = 1;
}

export { app };
