import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID, createHash } from "node:crypto";
import { createOrRecoverOrder } from "./provider-orders.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
test("provider order persistence and recovery work under restricted runtime role", {
  skip: !databaseUrl,
}, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const runtimeErrors = [];
  const runtime = {
    async connect() {
      const client = await admin.connect();
      await client.query("SET ROLE pfa_payment_runtime");
      return {
        query: async (...args) => {
          try {
            return await client.query(...args);
          } catch (error) {
            runtimeErrors.push({ code: error?.code ?? null, message: error?.message ?? "Database operation failed" });
            throw error;
          }
        },
        release: async () => {
          await client.query("RESET ROLE");
          client.release();
        },
      };
    },
  };
  const requestId = randomUUID();
  const staleRequestId = randomUUID();
  const paymentId = randomUUID();
  const attemptId = randomUUID();
  const receipt = "pfa_" + randomUUID().replaceAll("-", "");
  const keyHash = createHash("sha256").update(randomUUID()).digest();
  const orderId = "order_" + randomUUID().replaceAll("-", "");
  const attempt = {
    id: attemptId,
    state: "creating",
    provider_receipt: receipt,
    payment_transaction_id: paymentId,
    request_type: "sponsor_day",
    request_id: requestId,
    amount_paise: 125000,
    currency: "INR",
  };
  try {
    await admin.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Provider Test', 'general', 125000, 'INR')",
      [requestId],
    );
    await admin.query(
      "INSERT INTO public.payment_transactions (id, sponsor_day_request_id, gateway, amount_paise, currency, status, payment_method) VALUES ($1, $2, 'razorpay', 125000, 'INR', 'created', 'online')",
      [paymentId, requestId],
    );
    await admin.query(
      `INSERT INTO public.payment_order_attempts
       (id, request_type, request_id, idempotency_key_hash, payment_transaction_id,
        amount_paise, currency, provider_receipt, state)
       VALUES ($1, 'sponsor_day', $2, $3, $4, 125000, 'INR', $5, 'creating')`,
      [attemptId, requestId, keyHash, paymentId, receipt],
    );

    const provider = {
      async createOrder(input) {
        assert.equal(input.receipt, receipt);
        return {
          id: orderId, receipt, amount: 125000, currency: "INR",
          notes: {
            pfa_payment_transaction_id: paymentId,
            pfa_request_type: "sponsor_day",
            pfa_request_id: requestId,
          },
        };
      },
      async getOrdersByReceipt() { throw new Error("Lookup should not be needed"); },
    };
    const result = await createOrRecoverOrder({
      pool: runtime, provider, attempt, freshClaim: true,
    });
    assert.deepEqual(result, { action: "order_ready", orderId });

    const stored = await admin.query(
      `SELECT a.state, a.provider_order_id, p.status, p.gateway_order_id
         FROM public.payment_order_attempts a
         JOIN public.payment_transactions p ON p.id = a.payment_transaction_id
        WHERE a.id = $1`,
      [attemptId],
    );
    assert.deepEqual(stored.rows[0], {
      state: "created",
      provider_order_id: orderId,
      status: "pending",
      gateway_order_id: orderId,
    });

    // An uncertain create is moved atomically to reconciliation_required;
    // subsequent recovery performs lookup only and never posts another order.
    const staleAttemptId = randomUUID();
    const stalePaymentId = randomUUID();
    const staleReceipt = "pfa_" + randomUUID().replaceAll("-", "");
    await admin.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Stale Test', 'general', 125000, 'INR')",
      [staleRequestId],
    );
    await admin.query(
      "INSERT INTO public.payment_transactions (id, sponsor_day_request_id, gateway, amount_paise, currency, status, payment_method) VALUES ($1, $2, 'razorpay', 125000, 'INR', 'created', 'online')",
      [stalePaymentId, staleRequestId],
    );
    await admin.query(
      `INSERT INTO public.payment_order_attempts
       (id, request_type, request_id, idempotency_key_hash, payment_transaction_id,
        amount_paise, currency, provider_receipt, state)
       VALUES ($1, 'sponsor_day', $2, $3, $4, 125000, 'INR', $5, 'creating')`,
      [staleAttemptId, staleRequestId, createHash("sha256").update(randomUUID()).digest(), stalePaymentId, staleReceipt],
    );
    let createCalls = 0;
    let lookupCalls = 0;
    const recoveryProvider = {
      async createOrder() { createCalls++; throw new Error("Must not POST on stale claim"); },
      async getOrdersByReceipt(gotReceipt) {
        lookupCalls++;
        assert.equal(gotReceipt, staleReceipt);
        return { items: [] };
      },
    };
    const recoveryDbResults = [];
    const recovered = await createOrRecoverOrder({
      pool: runtime,
      databaseApi: {
        async markRazorpayOrderReconciliationRequired(args) {
          const result = await (await import("./database/provider-order-api.js")).createProviderOrderDatabaseApi({ pool: runtime }).markRazorpayOrderReconciliationRequired(args);
          recoveryDbResults.push(result);
          return result;
        },
        async attachRazorpayOrder(args) {
          return (await import("./database/provider-order-api.js")).createProviderOrderDatabaseApi({ pool: runtime }).attachRazorpayOrder(args);
        },
      },
      provider: recoveryProvider,
      attempt: { ...attempt, id: staleAttemptId, request_id: staleRequestId, payment_transaction_id: stalePaymentId, provider_receipt: staleReceipt },
      freshClaim: false,
    });
    assert.equal(recovered.action, "reconciliation_required");
    assert.deepEqual(runtimeErrors, [], "restricted runtime database operation failed during stale-order recovery");
    assert.deepEqual(recoveryDbResults, [{ action: "marked" }], "stale recovery database action was unexpected");
    assert.equal(createCalls, 0);
    assert.equal(lookupCalls, 1);
    const stale = await admin.query(
      `SELECT a.state, p.status FROM public.payment_order_attempts a
       JOIN public.payment_transactions p ON p.id = a.payment_transaction_id
       WHERE a.id = $1`,
      [staleAttemptId],
    );
    assert.deepEqual(stale.rows[0], {
      state: "reconciliation_required",
      status: "verification_required",
    });
  } finally {
    await admin.end();
  }
});
