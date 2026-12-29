/**
 * Read-only provider lookup for gateway refunds with an uncertain/pending
 * outcome. This worker never submits a refund. A missing match is not proof
 * that Razorpay did not accept the original request.
 */
export function createRefundReconciliationWorker({ pool, provider }) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function"
      || !provider || typeof provider.getRefunds !== "function"
      || typeof provider.getRefund !== "function") {
    throw new TypeError("Refund reconciliation dependencies are required.");
  }

  async function persistProviderState(candidate, refund) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const parentIdentity = await client.query(
        `SELECT sponsor_day_request_id, flexible_donation_request_id
           FROM public.payment_transactions WHERE id = $1`,
        [candidate.payment_transaction_id],
      );
      if (parentIdentity.rowCount !== 1) throw new Error("Refund payment mapping unavailable.");
      const refs = parentIdentity.rows[0];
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
        [candidate.payment_transaction_id],
      );
      if (payment.rowCount !== 1
          || payment.rows[0].gateway_payment_id !== candidate.gateway_payment_id
          || Number(payment.rows[0].amount_paise) !== Number(candidate.amount_paise)
          || payment.rows[0].currency !== candidate.currency
          || !["verified_paid", "refunded"].includes(payment.rows[0].status)) {
        throw new Error("Refund payment ledger no longer matches the reconciliation candidate.");
      }

      const stored = await client.query(
        `SELECT id, status, amount_paise, currency, provider_refund_id
           FROM public.payment_refund_requests
          WHERE id = $1 AND payment_transaction_id = $2
            AND refund_method = 'gateway'
          FOR UPDATE`,
        [candidate.id, candidate.payment_transaction_id],
      );
      if (stored.rowCount !== 1
          || !["provider_pending", "manual_review"].includes(stored.rows[0].status)
          || Number(stored.rows[0].amount_paise) !== Number(refund.amount)
          || stored.rows[0].currency !== refund.currency
          || (stored.rows[0].provider_refund_id
              && stored.rows[0].provider_refund_id !== refund.id)) {
        throw new Error("Provider refund does not match the current authorised refund request.");
      }

      const current = stored.rows[0];
      const nextStatus = refund.status === "processed"
        ? "succeeded"
        : refund.status === "pending" && current.status === "provider_pending"
          ? "provider_pending" : "manual_review";
      const eventType = refund.status === "processed"
        ? "provider_succeeded"
        : refund.status === "failed" ? "provider_failed" : "reconciled";
      const safeFailureCode = typeof refund.error_code === "string"
        && /^[A-Za-z0-9_.-]{1,64}$/.test(refund.error_code)
        ? refund.error_code : null;

      await client.query(
        `UPDATE public.payment_refund_requests
            SET status = $2,
                provider_refund_id = $3,
                provider_status = $4,
                provider_failure_code = $5,
                completed_at = CASE WHEN $2 = 'succeeded' THEN now() ELSE completed_at END,
                completion_evidence_ref = CASE WHEN $2 = 'succeeded'
                  THEN 'razorpay_reconciliation:' || $6 ELSE completion_evidence_ref END,
                updated_at = now()
          WHERE id = $1`,
        [candidate.id, nextStatus, refund.id, refund.status, safeFailureCode, refund.id],
      );
      await client.query(
        `INSERT INTO public.payment_refund_events
           (refund_request_id, event_type, previous_status, new_status,
            evidence_reference, metadata_redacted)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
        [candidate.id, eventType, current.status, nextStatus,
          "razorpay_reconciliation:" + refund.id,
          JSON.stringify({
            provider_refund_id: refund.id,
            provider_status: refund.status,
            amount_paise: refund.amount,
            currency: refund.currency,
          })],
      );
      if (nextStatus === "succeeded" && payment.rows[0].status !== "refunded") {
        await client.query(
          "UPDATE public.payment_transactions SET status = 'refunded' WHERE id = $1",
          [candidate.payment_transaction_id],
        );
      }
      await client.query("COMMIT");
      return nextStatus;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return async function reconcileRefunds({ limit = 20 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("Refund reconciliation batch size is invalid.");
    }
    const selected = await pool.query(
      `SELECT r.id, r.payment_transaction_id, r.amount_paise, r.currency,
              r.status, r.provider_refund_id, p.gateway_payment_id
         FROM public.payment_refund_requests r
         JOIN public.payment_transactions p ON p.id = r.payment_transaction_id
        WHERE r.refund_method = 'gateway'
          AND r.status IN ('provider_pending', 'manual_review')
          AND p.gateway = 'razorpay'
          AND p.gateway_payment_id IS NOT NULL
        ORDER BY r.requested_at, r.id
        LIMIT $1`,
      [limit],
    );

    const results = [];
    for (const candidate of selected.rows) {
      let matches;
      if (candidate.provider_refund_id) {
        const found = await provider.getRefund(
          candidate.gateway_payment_id, candidate.provider_refund_id,
        );
        matches = [found];
      } else {
        const collection = await provider.getRefunds(candidate.gateway_payment_id);
        const items = Array.isArray(collection?.items) ? collection.items : null;
        if (!items || typeof collection.incomplete !== "boolean") {
          throw new Error("Razorpay refund collection response is invalid.");
        }
        if (collection.incomplete) {
          results.push({
            refundRequestId: candidate.id,
            status: "provider_collection_incomplete_manual_review",
          });
          continue;
        }
        const receipt = "pfa_" + candidate.id.replaceAll("-", "");
        matches = items.filter(item => item?.receipt === receipt);
      }

      if (matches.length === 0) {
        results.push({ refundRequestId: candidate.id, status: "not_found_no_resubmission" });
        continue;
      }
      if (matches.length !== 1) {
        results.push({ refundRequestId: candidate.id, status: "multiple_provider_matches_manual_review" });
        continue;
      }
      const refund = matches[0];
      if (!refund || refund.payment_id !== candidate.gateway_payment_id
          || Number(refund.amount) !== Number(candidate.amount_paise)
          || refund.currency !== candidate.currency
          || !["pending", "processed", "failed"].includes(refund.status)
          || !/^rfnd_[A-Za-z0-9]+$/.test(refund.id ?? "")) {
        results.push({ refundRequestId: candidate.id, status: "provider_match_mismatch_manual_review" });
        continue;
      }
      const status = await persistProviderState(candidate, refund);
      results.push({ refundRequestId: candidate.id, status, providerRefundId: refund.id });
    }
    return { inspected: selected.rowCount, results };
  };
}
