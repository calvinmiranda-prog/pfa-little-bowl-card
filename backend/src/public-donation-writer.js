import { hashRefundCapability } from "./refund-capability.js";

/**
 * Public donation intake writer. The database function atomically persists
 * the donation, consent evidence and a request-bound hash of the refund bearer.
 */
export async function createPublicDonationRequest({ pool, requestType, submission, idempotencyKey }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A database pool is required.");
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
  const result = await pool.query(
    "SELECT private.pfa_create_public_donation_request($1::jsonb) AS request_id",
    [JSON.stringify(payload)],
  );
  if (!result.rowCount || !result.rows[0]?.request_id) {
    throw new Error("Donation request creation returned no identifier.");
  }
  return { ok: true, requestId: result.rows[0].request_id };
}
