/**
 * Single-attempt Razorpay refund submission worker core.
 *
 * Database access is function-only: the dedicated worker identity can claim a
 * refund and record its provider outcome, but cannot read or mutate ledger
 * tables directly. Only signed webhook/reconciliation evidence finalises paid
 * payment state.
 */
export function createRefundSubmissionWorker({ pool, provider }) {
  if (!pool || typeof pool.query !== "function"
      || !provider || typeof provider.createRefund !== "function") {
    throw new TypeError("Refund worker dependencies are required.");
  }

  async function recordOutcome(claim, outcome) {
    const safeFailureCode = typeof outcome.failureCode === "string"
      && /^[A-Za-z0-9_.-]{1,64}$/.test(outcome.failureCode)
      ? outcome.failureCode : null;
    const result = await pool.query(
      `SELECT status, event_type
         FROM private.pfa_record_refund_submission_outcome(
           $1::uuid, $2::uuid, $3::text, $4::bigint, $5::text,
           $6::text, $7::text, $8::text, $9::text
         )`,
      [
        claim.refund_request_id,
        claim.payment_transaction_id,
        claim.provider_payment_id,
        claim.amount_paise,
        claim.currency,
        outcome.kind,
        outcome.refundId ?? null,
        outcome.providerStatus ?? "unknown",
        safeFailureCode,
      ],
    );
    if (result.rowCount !== 1 || !result.rows[0]?.status) {
      throw new Error("Refund submission outcome was not recorded.");
    }
    return result.rows[0];
  }

  return async function submitNextRefund() {
    const claimed = await pool.query(
      "SELECT * FROM private.pfa_claim_refund_submission()",
    );
    if (!claimed.rowCount) return { status: "idle" };
    const claim = claimed.rows[0];

    let response;
    try {
      response = await provider.createRefund(claim.provider_payment_id, {
        amountPaise: Number(claim.amount_paise),
        receipt: claim.provider_receipt,
        idempotencyKey: claim.provider_idempotency_key,
      });
    } catch {
      // A timeout may follow provider acceptance. Do not retry automatically
      // or rotate the persisted idempotency key.
      const recorded = await recordOutcome(claim, {
        kind: "unknown", providerStatus: "unknown",
        failureCode: "provider_outcome_unknown",
      });
      return { status: recorded.status, refundRequestId: claim.refund_request_id };
    }

    const valid = response && /^rfnd_[A-Za-z0-9]+$/.test(response.id ?? "")
      && response.payment_id === claim.provider_payment_id
      && Number(response.amount) === Number(claim.amount_paise)
      && response.currency === claim.currency
      && ["pending", "processed", "failed"].includes(response.status);
    if (!valid) {
      const recorded = await recordOutcome(claim, {
        kind: "unknown", providerStatus: "unknown",
        failureCode: "provider_response_unmatched",
      });
      return { status: recorded.status, refundRequestId: claim.refund_request_id };
    }

    const recorded = await recordOutcome(claim, {
      kind: "provider_response",
      refundId: response.id,
      providerStatus: response.status,
      failureCode: response.error_code ?? null,
    });
    return {
      status: recorded.status,
      refundRequestId: claim.refund_request_id,
      providerRefundId: response.id,
    };
  };
}
