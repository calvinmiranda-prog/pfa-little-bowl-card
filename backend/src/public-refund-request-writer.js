import { createHash } from "node:crypto";
import { hashRefundCapability } from "./refund-capability.js";
import { createPublicPaymentDatabaseApi } from "./database/public-payment-api.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Record a donor-authorised full refund request without exposing ledger IDs. */
export async function createPublicRefundRequest({ pool, databaseApi = null, refundCapability, idempotencyKey }) {
  if (!databaseApi && (!pool || typeof pool.query !== "function")) {
    throw new TypeError("A database pool or public payment database API is required.");
  }
  const capabilityHash = hashRefundCapability(refundCapability);
  if (!capabilityHash || typeof idempotencyKey !== "string" || !UUID_V4.test(idempotencyKey)) {
    return { ok: false, reason: "invalid_public_refund_request" };
  }
  const requestKeyHash = createHash("sha256").update(idempotencyKey, "utf8").digest("hex");
  try {
    const api = databaseApi ?? createPublicPaymentDatabaseApi({ pool });
    const result = await api.requestFullRefund({
      capabilityHash,
      idempotencyHash: requestKeyHash,
    });
    if (result.rowCount !== 1) return { ok: false, reason: "refund_request_unavailable" };
    return { ok: true, createdNow: result.rows[0].created_now === true };
  } catch (error) {
    // Do not leak whether a code, payment, or donor record exists.
    if (error.code === "22023" || error.code === "P0001" || error.code === "PFA01") {
      return { ok: false, reason: "refund_request_unavailable" };
    }
    throw error;
  }
}
