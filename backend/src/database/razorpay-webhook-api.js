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
 * Narrow database boundary for verified Razorpay webhook events.
 * SQL functions own event deduplication, lock ordering, ledger transitions,
 * and conflict incident recording in a single transaction.
 */
export function createRazorpayWebhookDatabaseApi({ pool }) {
  if (!pool || (typeof pool.query !== "function" && typeof pool.connect !== "function")) throw new TypeError("A PostgreSQL pool or query client is required.");
  return Object.freeze({
    async processCapturedPayment({ eventId, orderId, paymentId, amountPaise, currency }) {
      if (typeof eventId !== "string" || !eventId || eventId.length > 128
          || typeof orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(orderId)
          || typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId)
          || !Number.isSafeInteger(amountPaise) || amountPaise <= 0
          || currency !== "INR") throw new TypeError("Invalid captured-payment webhook arguments.");
      const result = await queryDatabase(pool, 
        "SELECT private.pfa_process_razorpay_captured_payment($1::text, $2::text, $3::text, $4::bigint, $5::text) AS result",
        [eventId, orderId, paymentId, amountPaise, currency],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Captured-payment function returned an invalid result.");
      }
      return value;
    },
  });
}
