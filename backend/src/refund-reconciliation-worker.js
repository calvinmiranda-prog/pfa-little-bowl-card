/**
 * Read-only provider lookup for gateway refunds with uncertain/pending outcomes.
 * All ledger access is through an execute-only database function API.
 */
export function createRefundReconciliationWorker({ pool, provider }) {
  if (!pool || typeof pool.query !== "function"
      || !provider || typeof provider.getRefunds !== "function"
      || typeof provider.getRefund !== "function") {
    throw new TypeError("Refund reconciliation dependencies are required.");
  }

  return async function reconcileRefunds({ limit = 20 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new TypeError("Refund reconciliation batch size is invalid.");
    }
    const selected = await pool.query(
      "SELECT * FROM private.pfa_claim_refunds_for_reconciliation($1::integer)",
      [limit],
    );
    const candidates = selected.rows ?? [];
    const results = [];

    for (const candidate of candidates) {
      if (!candidate || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.refund_request_id ?? "")
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.payment_transaction_id ?? "")
          || !/^pay_[A-Za-z0-9]+$/.test(candidate.provider_payment_id ?? "")
          || !Number.isSafeInteger(Number(candidate.amount_paise))
          || Number(candidate.amount_paise) <= 0 || candidate.currency !== "INR") {
        throw new Error("Refund reconciliation candidate is invalid.");
      }
      let matches;
      if (candidate.provider_refund_id) {
        const found = await provider.getRefund(
          candidate.provider_payment_id, candidate.provider_refund_id,
        );
        matches = [found];
      } else {
        const collection = await provider.getRefunds(candidate.provider_payment_id);
        const items = Array.isArray(collection?.items) ? collection.items : null;
        if (!items || typeof collection.incomplete !== "boolean") {
          throw new Error("Razorpay refund collection response is invalid.");
        }
        if (collection.incomplete) {
          results.push({ refundRequestId: candidate.refund_request_id, status: "provider_collection_incomplete_manual_review" });
          continue;
        }
        const receipt = "pfa_" + candidate.refund_request_id.replaceAll("-", "");
        matches = items.filter(item => item?.receipt === receipt);
      }

      if (matches.length === 0) {
        results.push({ refundRequestId: candidate.refund_request_id, status: "not_found_no_resubmission" });
        continue;
      }
      if (matches.length !== 1) {
        results.push({ refundRequestId: candidate.refund_request_id, status: "multiple_provider_matches_manual_review" });
        continue;
      }
      const refund = matches[0];
      if (!refund || refund.payment_id !== candidate.provider_payment_id
          || Number(refund.amount) !== Number(candidate.amount_paise)
          || refund.currency !== candidate.currency
          || !["pending", "processed", "failed"].includes(refund.status)
          || !/^rfnd_[A-Za-z0-9]+$/.test(refund.id ?? "")) {
        results.push({ refundRequestId: candidate.refund_request_id, status: "provider_match_mismatch_manual_review" });
        continue;
      }

      const safeFailureCode = typeof refund.error_code === "string"
        && /^[A-Za-z0-9_.-]{1,64}$/.test(refund.error_code) ? refund.error_code : null;
      const persisted = await pool.query(
        `SELECT private.pfa_record_refund_reconciliation(
           $1::uuid,$2::uuid,$3::text,$4::bigint,$5::text,$6::text,$7::text,$8::uuid,$9::text
         ) AS status`,
        [candidate.refund_request_id, candidate.payment_transaction_id,
         candidate.provider_payment_id, candidate.amount_paise, candidate.currency,
         refund.id, refund.status, candidate.claim_token, safeFailureCode],
      );
      const status = persisted.rows?.[0]?.status;
      if (persisted.rowCount !== 1 || !status) {
        throw new Error("Refund reconciliation outcome was not recorded.");
      }
      results.push({ refundRequestId: candidate.refund_request_id, status, providerRefundId: refund.id });
    }
    return { inspected: candidates.length, results };
  };
}
