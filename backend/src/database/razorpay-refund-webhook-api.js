async function queryDatabase(pool, sql, params) {
  if (typeof pool.query === "function") return pool.query(sql, params);
  if (typeof pool.connect === "function") {
    const client = await pool.connect();
    try { return await client.query(sql, params); }
    finally { await client.release(); }
  }
  throw new TypeError("A PostgreSQL pool or query client is required.");
}

/**
 * Restricted database boundary for signed Razorpay refund webhook events.
 * The SQL function must atomically deduplicate the event, validate the
 * authorised refund/payment mapping, apply status transitions, and append
 * the redacted refund event record.
 */
export function createRazorpayRefundWebhookDatabaseApi({ pool }) {
  if (!pool || (typeof pool.query !== "function" && typeof pool.connect !== "function")) throw new TypeError("A PostgreSQL pool or query client is required.");
  return Object.freeze({
    async processRefundEvent({ eventId, eventType, refundId, paymentId, amountPaise, currency, providerStatus, failureCode = null }) {
      if (typeof eventId !== "string" || !eventId || eventId.length > 128
          || !["refund.created", "refund.processed", "refund.failed"].includes(eventType)
          || typeof refundId !== "string" || !/^rfnd_[A-Za-z0-9]+$/.test(refundId)
          || typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId)
          || !Number.isSafeInteger(amountPaise) || amountPaise <= 0
          || currency !== "INR" || !["pending", "processed", "failed"].includes(providerStatus)
          || ({ "refund.created": "pending", "refund.processed": "processed", "refund.failed": "failed" })[eventType] !== providerStatus
          || (failureCode !== null && (typeof failureCode !== "string" || failureCode.length > 200))) {
        throw new TypeError("Invalid refund webhook arguments.");
      }
      const result = await queryDatabase(pool, 
        "SELECT private.pfa_process_razorpay_refund_event($1::text, $2::text, $3::text, $4::text, $5::bigint, $6::text, $7::text, $8::text) AS result",
        [eventId, eventType, refundId, paymentId, amountPaise, currency, providerStatus, failureCode],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Refund webhook function returned an invalid result.");
      }
      return value;
    },
  });
}
