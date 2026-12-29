import { hashIdempotencyKey } from "./idempotency.js";
import { createOrderClaimDatabaseApi } from "./database/order-claim-api.js";

const ALLOWED_ACTIONS = new Set([
  "claimed", "not_found", "ineligible_amount", "invalid_idempotency_key",
  "payment_policy_not_configured", "claim_race_conflict", "conflict",
  "terminal_attempt", "already_completed", "reuse_order", "reconcile_or_wait",
]);

/**
 * Claims one durable order attempt through a single database function.
 * All row locks, uniqueness checks and ledger writes happen inside PostgreSQL;
 * this Node layer never receives table-level access.
 */
export async function claimOrderAttempt({
  pool,
  databaseApi = null,
  requestType,
  requestId,
  idempotencyKey,
  minimumOnlineAmountPaise = 100,
}) {
  if (!["sponsor_day", "flexible_donation"].includes(requestType)) {
    return { action: "invalid_request" };
  }
  let keyHash;
  try { keyHash = hashIdempotencyKey(idempotencyKey); }
  catch { return { action: "invalid_idempotency_key" }; }

  if (!Number.isSafeInteger(minimumOnlineAmountPaise) || minimumOnlineAmountPaise < 100) {
    return { action: "payment_policy_not_configured" };
  }
  if (!databaseApi && (!pool || (typeof pool.query !== "function" && typeof pool.connect !== "function"))) {
    throw new TypeError("A database pool or order-claim database API is required.");
  }

  const api = databaseApi ?? createOrderClaimDatabaseApi({ pool });
  const result = await api.claimRazorpayOrderAttempt({
    requestType,
    requestId,
    idempotencyKeyHash: keyHash,
    minimumOnlineAmountPaise,
  });
  if (!result || typeof result !== "object" || !ALLOWED_ACTIONS.has(result.action)) {
    throw new Error("Order-claim database function returned an unsupported action.");
  }
  if (result.action === "claimed" || result.action === "reuse_order"
      || result.action === "reconcile_or_wait" || result.action === "already_completed") {
    const required = result.action === "claimed"
      ? ["attemptId", "requestType", "requestId", "paymentTransactionId", "receipt", "amountPaise", "currency", "state"]
      : result.action === "reuse_order"
        ? ["attemptId", "paymentTransactionId", "orderId", "amountPaise", "currency"]
        : result.action === "reconcile_or_wait"
          ? ["attemptId", "requestType", "requestId", "paymentTransactionId", "receipt", "amountPaise", "currency", "state"]
          : ["attemptId"];
    if (required.some((key) => result[key] === undefined || result[key] === null)) {
      throw new Error("Order-claim database function omitted required result fields.");
    }
  }
  return result;
}
