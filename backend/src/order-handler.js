import { claimOrderAttempt } from "./order-attempts.js";
import { createOrRecoverOrder } from "./provider-orders.js";

/** Idempotent HTTP order handler. Provider calls happen only after durable claim commit. */
export function createOrderHandler({ pool, provider, keyId, orderPolicy, claimAttempt = claimOrderAttempt, orderFlow = createOrRecoverOrder }) {
  return async function handleOrder(req, res, next) {
    const parsed = req.body;
    if (!parsed || !["sponsor_day", "flexible_donation"].includes(parsed.requestType)
        || typeof parsed.requestId !== "string"
        || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parsed.requestId)) {
      return res.status(400).json({ error: "Invalid order request." });
    }
    const idempotencyKey = req.get("idempotency-key");
    if (!idempotencyKey) {
      return res.status(428).json({ error: "Idempotency-Key header is required." });
    }
    try {
      const claim = await claimAttempt({
        pool, requestType: parsed.requestType, requestId: parsed.requestId, idempotencyKey,
        minimumOnlineAmountPaise: Math.max(100, orderPolicy?.minimumOnlineAmountPaise ?? 100),
      });
      if (claim.action === "payment_policy_not_configured") return res.status(503).json({ error: "Online donation policy has not been configured." });
      if (claim.action === "not_found") return res.status(404).json({ error: "Donation request not found." });
      if (claim.action === "ineligible_amount") return res.status(400).json({ error: "Donation amount or currency is not eligible for online checkout." });
      if (claim.action === "invalid_idempotency_key") return res.status(400).json({ error: "Invalid Idempotency-Key." });
      if (claim.action === "claim_race_conflict" || claim.action === "conflict") {
        return res.status(409).json({ error: "An order attempt already exists or the idempotency key conflicts.", code: claim.reason ?? claim.action });
      }
      if (claim.action === "terminal_attempt") return res.status(409).json({ error: "This checkout attempt is terminal. Start a new checkout.", code: claim.action });
      if (claim.action === "already_completed") return res.status(409).json({ error: "This donation has already completed checkout.", code: claim.action });
      if (claim.action === "reuse_order") {
        return res.status(200).json({
          paymentTransactionId: claim.paymentTransactionId,
          orderId: claim.orderId,
          amount: claim.amountPaise,
          currency: claim.currency,
          keyId,
          reused: true,
        });
      }
      if (!["claimed", "reconcile_or_wait"].includes(claim.action)) {
        return res.status(409).json({ error: "Order attempt cannot be processed.", code: claim.action });
      }

      const attempt = {
        id: claim.attemptId,
        request_type: claim.requestType,
        request_id: claim.requestId,
        payment_transaction_id: claim.paymentTransactionId,
        amount_paise: claim.amountPaise,
        currency: claim.currency,
        provider_receipt: claim.receipt,
        provider_order_id: claim.providerOrderId ?? null,
        state: claim.state,
      };
      const outcome = await orderFlow({
        pool, provider, attempt, freshClaim: claim.action === "claimed",
      });
      if (outcome.action === "order_ready" || outcome.action === "already_completed") {
        return res.status(claim.action === "claimed" ? 201 : 200).json({
          paymentTransactionId: claim.paymentTransactionId,
          orderId: outcome.orderId ?? claim.providerOrderId,
          amount: claim.amountPaise,
          currency: claim.currency,
          keyId,
          reused: claim.action !== "claimed",
        });
      }
      if (outcome.action === "reconciliation_required") {
        return res.status(202).json({ status: "reconciliation_pending", message: "The order result is being reconciled. Retry with the same Idempotency-Key." });
      }
      if (outcome.action === "manual_reconciliation_required") {
        return res.status(409).json({ status: "manual_reconciliation_required", message: "The provider order needs manual reconciliation. Do not start another checkout." });
      }
      return res.status(409).json({ error: "Order attempt is not eligible for checkout.", code: outcome.action });
    } catch (error) { return next(error); }
  };
}
