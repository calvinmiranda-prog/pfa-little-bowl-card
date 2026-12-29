/**
 * Minimal database-function boundary for browser checkout verification.
 * The caller receives no donor, refund, consent or unrelated ledger fields.
 */
export function createCheckoutVerificationDatabaseApi({ pool }) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL query client is required.");
  }
  return Object.freeze({
    async getCheckoutVerificationRecord(paymentTransactionId) {
      if (typeof paymentTransactionId !== "string"
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(paymentTransactionId)) {
        throw new TypeError("A valid payment transaction ID is required.");
      }
      const result = await pool.query(
        "SELECT private.pfa_get_razorpay_checkout_verification($1::uuid) AS result",
        [paymentTransactionId],
      );
      const value = result.rows?.[0]?.result;
      if (result.rowCount !== 1 || !value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Checkout verification function returned an invalid result.");
      }
      if (value.found !== true) return null;
      if (typeof value.orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(value.orderId)
          || !Number.isSafeInteger(value.amountPaise) || value.amountPaise <= 0
          || value.currency !== "INR" || typeof value.status !== "string") {
        throw new Error("Checkout verification function returned incomplete payment data.");
      }
      return Object.freeze({
        orderId: value.orderId,
        amountPaise: value.amountPaise,
        currency: value.currency,
        status: value.status,
      });
    },
  });
}
