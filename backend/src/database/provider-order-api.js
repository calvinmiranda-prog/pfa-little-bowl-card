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
 * Allowlisted database boundary for provider-order persistence.
 * Each function must perform its complete lock/update sequence atomically.
 */
export function createProviderOrderDatabaseApi({ pool }) {
  if (!pool || (typeof pool.query !== "function" && typeof pool.connect !== "function")) {
    throw new TypeError("A PostgreSQL pool or query client is required.");
  }
  return Object.freeze({
    async attachRazorpayOrder({ attemptId, orderId }) {
      if (typeof attemptId !== "string" || !attemptId
          || typeof orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(orderId)) {
        throw new TypeError("Invalid provider-order attachment arguments.");
      }
      const result = await queryDatabase(pool, 
        "SELECT private.pfa_attach_razorpay_order($1::uuid, $2::text) AS result",
        [attemptId, orderId],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Provider-order attachment returned an invalid result.");
      }
      return value;
    },
    async markRazorpayOrderReconciliationRequired({ attemptId, errorCode }) {
      if (typeof attemptId !== "string" || !attemptId
          || typeof errorCode !== "string" || !/^[a-z0-9_]{1,80}$/.test(errorCode)) {
        throw new TypeError("Invalid order-reconciliation arguments.");
      }
      const result = await queryDatabase(pool,
        "SELECT private.pfa_mark_razorpay_order_reconciliation_required($1::uuid, $2::text) AS result",
        [attemptId, errorCode],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Order-reconciliation function returned an invalid result.");
      }
      return value;
    },
  });
}
