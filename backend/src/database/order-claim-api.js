/**
 * Narrow order-claim database adapter. The backing function must atomically
 * lock the donation request, validate its stored INR amount, enforce the
 * idempotency/active-attempt constraints, and create the ledger + attempt.
 * No table access is exposed to this module.
 */
export function createOrderClaimDatabaseApi({ pool }) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL query client is required.");
  }
  return Object.freeze({
    async claimRazorpayOrderAttempt({ requestType, requestId, idempotencyKeyHash, minimumOnlineAmountPaise }) {
      if (!["sponsor_day", "flexible_donation"].includes(requestType)
          || typeof requestId !== "string"
          || !Buffer.isBuffer(idempotencyKeyHash) || idempotencyKeyHash.length !== 32
          || !Number.isSafeInteger(minimumOnlineAmountPaise) || minimumOnlineAmountPaise < 100) {
        throw new TypeError("Invalid order-claim arguments.");
      }
      const result = await pool.query(
        "SELECT private.pfa_claim_razorpay_order_attempt($1::text, $2::uuid, $3::bytea, $4::bigint) AS result",
        [requestType, requestId, idempotencyKeyHash, minimumOnlineAmountPaise],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Order-claim function returned an invalid result.");
      }
      return value;
    },
  });
}
