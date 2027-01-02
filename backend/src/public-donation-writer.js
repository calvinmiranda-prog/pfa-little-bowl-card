import { hashRefundCapability } from "./refund-capability.js";
import { createPublicPaymentDatabaseApi } from "./database/public-payment-api.js";

/**
 * Public donation intake writer. The database function atomically persists
 * the donation, consent evidence and a request-bound hash of the refund bearer.
 */
export async function createPublicDonationRequest({ pool, databaseApi = null, requestType, submission, idempotencyKey }) {
  if (!databaseApi && (!pool || typeof pool.query !== "function")) {
    throw new TypeError("A database pool or public payment database API is required.");
  }
  if (typeof idempotencyKey !== "string"
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return { ok: false, reason: "invalid_idempotency_key" };
  }
  if (!["sponsor_day", "flexible_donation"].includes(requestType)) {
    return { ok: false, reason: "unsupported_request_type" };
  }
  const capabilityHash = hashRefundCapability(submission?.refundCapability);
  if (!capabilityHash || !submission?.ok || !submission.request
      || submission.request.currency !== "INR"
      || !Number.isSafeInteger(submission.request.amountPaise)
      || submission.request.amountPaise <= 0
      || submission.request.privacyNoticeAccepted !== true
      || typeof submission.request.policyVersion !== "string"
      || typeof submission.request.privacyNoticeVersion !== "string"
      || typeof submission.request.retentionScheduleId !== "string"
      || typeof submission.request.retentionEffectiveAt !== "string") {
    return { ok: false, reason: "invalid_validated_submission" };
  }

  const payload = {
    requestType,
    idempotencyKey,
    refundCapabilityHash: capabilityHash,
    ...submission.request,
    consentEvents: submission.consentEvents ?? [],
  };
  const api = databaseApi ?? createPublicPaymentDatabaseApi({ pool });
  const requestId = await api.createDonationRequest(payload);
  return { ok: true, requestId };
}
