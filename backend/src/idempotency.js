import { createHash } from "node:crypto";

const KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
const ACTIVE_STATES = new Set(["creating", "created", "reconciliation_required"]);
const TERMINAL_STATES = new Set(["failed_confirmed", "completed"]);

export function hashIdempotencyKey(value) {
  if (typeof value !== "string" || !KEY_PATTERN.test(value)) {
    throw new TypeError("Idempotency-Key must be 32–128 URL-safe characters.");
  }
  return createHash("sha256").update(value, "utf8").digest();
}

function sameRequest(attempt, request) {
  return attempt.request_type === request.requestType
    && attempt.request_id === request.requestId
    && Number(attempt.amount_paise) === request.amountPaise
    && attempt.currency === request.currency;
}

/**
 * Pure decision function for the order-claim transaction.
 * The caller must lock/read rows and enforce unique constraints in PostgreSQL;
 * this helper is not a substitute for database concurrency control.
 */
export function decideOrderAttempt({ sameKeyAttempt, activeAttempt, request }) {
  if (sameKeyAttempt) {
    if (!sameRequest(sameKeyAttempt, request)) {
      return { action: "conflict", reason: "idempotency_key_reused_for_different_request" };
    }
    if (sameKeyAttempt.state === "created") {
      return { action: "reuse_order", attemptId: sameKeyAttempt.id, orderId: sameKeyAttempt.provider_order_id };
    }
    if (sameKeyAttempt.state === "completed") {
      return { action: "already_completed", attemptId: sameKeyAttempt.id };
    }
    if (sameKeyAttempt.state === "creating" || sameKeyAttempt.state === "reconciliation_required") {
      return { action: "reconcile_or_wait", attemptId: sameKeyAttempt.id };
    }
    if (sameKeyAttempt.state === "failed_confirmed") {
      return { action: "terminal_attempt", attemptId: sameKeyAttempt.id };
    }
    return { action: "conflict", reason: "unknown_attempt_state" };
  }

  if (activeAttempt && ACTIVE_STATES.has(activeAttempt.state)) {
    return { action: "conflict", reason: "another_active_attempt_exists", attemptId: activeAttempt.id };
  }

  if (activeAttempt && !TERMINAL_STATES.has(activeAttempt.state)) {
    return { action: "conflict", reason: "unknown_active_attempt_state", attemptId: activeAttempt.id };
  }

  return { action: "claim_new_attempt" };
}
