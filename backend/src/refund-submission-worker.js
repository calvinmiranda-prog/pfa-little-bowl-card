/**
 * Single-attempt Razorpay refund submission worker core.
 *
 * The database claim commits before provider I/O. A claimed item is never
 * automatically reclaimed after a crash or timeout: uncertain outcomes move
 * to manual review and must be reconciled using the same stored provider key.
 */
export function createRefundSubmissionWorker({ pool, provider }) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function"
      || !provider || typeof provider.createRefund !== "function") {
    throw new TypeError("Refund worker dependencies are required.");
  }

  async function recordOutcome(claim, outcome) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const identity = await client.query(
        `SELECT sponsor_day_request_id, flexible_donation_request_id
           FROM public.payment_transactions WHERE id = $1`,
        [claim.payment_transaction_id],
      );
      if (identity.rowCount !== 1) throw new Error("Refund payment mapping unavailable.");
      const refs = identity.rows[0];
      const requestId = refs.sponsor_day_request_id ?? refs.flexible_donation_request_id;
      const requestTable = refs.sponsor_day_request_id
        ? "sponsor_day_requests"
        : refs.flexible_donation_request_id
          ? "flexible_donation_requests" : null;
      if (!requestId || !requestTable) throw new Error("Refund parent mapping unavailable.");

      const parent = await client.query(
        `SELECT id FROM public.${requestTable} WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      if (parent.rowCount !== 1) throw new Error("Refund parent record unavailable.");

      const payment = await client.query(
        `SELECT id, amount_paise, currency, status, gateway_payment_id
           FROM public.payment_transactions
          WHERE id = $1 AND gateway = 'razorpay' FOR UPDATE`,
        [claim.payment_transaction_id],
      );
      if (payment.rowCount !== 1
          || payment.rows[0].gateway_payment_id !== claim.provider_payment_id
          || Number(payment.rows[0].amount_paise) !== Number(claim.amount_paise)
          || payment.rows[0].currency !== claim.currency) {
        throw new Error("Refund payment ledger changed during provider submission.");
      }

      const refund = await client.query(
        `SELECT id, status, amount_paise, currency, refund_method,
                provider_refund_id
           FROM public.payment_refund_requests
          WHERE id = $1 FOR UPDATE`,
        [claim.refund_request_id],
      );
      if (refund.rowCount !== 1 || refund.rows[0].status !== "processing"
          || refund.rows[0].refund_method !== "gateway"
          || Number(refund.rows[0].amount_paise) !== Number(claim.amount_paise)
          || refund.rows[0].currency !== claim.currency
          || (refund.rows[0].provider_refund_id
              && refund.rows[0].provider_refund_id !== outcome.refundId)) {
        throw new Error("Refund request changed during provider submission.");
      }

      const safeFailureCode = typeof outcome.failureCode === "string"\n        && /^[A-Za-z0-9_.-]{1,64}$/.test(outcome.failureCode)\n        ? outcome.failureCode : null;\n      const nextStatus = outcome.kind === "provider_response"
        && outcome.providerStatus !== "failed"
        ? "provider_pending" : "manual_review";
      const eventType = outcome.kind === "provider_response"
        ? (outcome.providerStatus === "failed" ? "provider_failed" : "provider_submitted")
        : "outcome_unknown";
      await client.query(
        `UPDATE public.payment_refund_requests
            SET status = $2,
                provider_refund_id = COALESCE(provider_refund_id, $3),
                provider_status = $4,
                provider_failure_code = $5,
                updated_at = now()
          WHERE id = $1`,
        [claim.refund_request_id, nextStatus, outcome.refundId ?? null,
          outcome.providerStatus ?? "unknown", safeFailureCode],
      );
      await client.query(
        `INSERT INTO public.payment_refund_events
           (refund_request_id, event_type, previous_status, new_status,
            evidence_reference, metadata_redacted)
         VALUES ($1, $2, 'processing', $3, $4, $5::jsonb)`,
        [claim.refund_request_id, eventType, nextStatus,
          outcome.refundId ? "razorpay_refund:" + outcome.refundId : "razorpay_submission_outcome_unknown",
          JSON.stringify({
            provider_status: outcome.providerStatus ?? "unknown",
            provider_refund_id: outcome.refundId ?? null,
            failure_code: safeFailureCode,
          })],
      );
      await client.query("COMMIT");
      return { status: nextStatus, eventType };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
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
      // A timeout, connection loss or provider error may have happened after
      // Razorpay accepted the request. Never retry automatically or rotate key.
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
