import { createProviderOrderDatabaseApi } from "./database/provider-order-api.js";

/**
 * Razorpay provider-order orchestration. Provider calls remain outside database
 * transactions; all durable state changes are delegated to atomic DB functions.
 */
function matchesAttempt(order, attempt) {
  const notes = order?.notes ?? {};
  return Boolean(
    order?.id
    && order.receipt === attempt.provider_receipt
    && order.amount === Number(attempt.amount_paise)
    && order.currency === attempt.currency
    && notes.pfa_payment_transaction_id === attempt.payment_transaction_id
    && notes.pfa_request_type === attempt.request_type
    && notes.pfa_request_id === attempt.request_id
  );
}

async function persistOrder({ databaseApi, attempt, order }) {
  const result = await databaseApi.attachRazorpayOrder({
    attemptId: attempt.id,
    orderId: order.id,
  });
  if (result.action === "order_ready" || result.action === "already_completed") {
    return { action: result.action, orderId: result.orderId ?? order.id };
  }
  if (result.action === "conflict" || result.action === "not_found"
      || result.action === "invalid_state") {
    throw new Error("Database rejected provider-order attachment: " + result.action);
  }
  throw new Error("Provider-order database function returned an unsupported action.");
}

async function markReconciliationRequired(databaseApi, attemptId, errorCode = "provider_result_uncertain") {
  const result = await databaseApi.markRazorpayOrderReconciliationRequired({
    attemptId,
    errorCode,
  });
  if (!["marked", "unchanged", "not_found"].includes(result.action)) {
    throw new Error("Order-reconciliation database function returned an unsupported action.");
  }
  return result;
}

export async function createOrRecoverOrder({
  pool,
  databaseApi = null,
  provider,
  attempt,
  freshClaim = false,
}) {
  if (!attempt?.id || !attempt.provider_receipt || !attempt.payment_transaction_id) {
    throw new TypeError("A persisted order attempt is required.");
  }
  const api = databaseApi ?? createProviderOrderDatabaseApi({ pool });
  let order;
  if (attempt.state === "creating" && freshClaim === true) {
    try {
      order = await provider.createOrder({
        amount: Number(attempt.amount_paise),
        currency: attempt.currency,
        receipt: attempt.provider_receipt,
        notes: {
          pfa_payment_transaction_id: attempt.payment_transaction_id,
          pfa_request_type: attempt.request_type,
          pfa_request_id: attempt.request_id,
        },
      });
    } catch {
      await markReconciliationRequired(api, attempt.id);
      return { action: "reconciliation_required" };
    }
  } else if (attempt.state === "creating" || attempt.state === "reconciliation_required") {
    // Recovery is lookup-only. Never POST a replacement order after uncertainty.
    // A concurrent request may observe the durable claim while the first
    // request is still inside the provider create call. Do not mark that
    // active claim stale: doing so can race the first request's attachment
    // and strand a successfully-created provider order. Recovery remains
    // lookup-only; a truly stale attempt is escalated by the reconciliation
    // worker/staff path rather than mutated by an overlapping HTTP replay.
    let results;
    try {
      results = await provider.getOrdersByReceipt(attempt.provider_receipt);
    } catch {
      return { action: "reconciliation_required" };
    }
    const items = Array.isArray(results?.items) ? results.items : [];
    if (results?.incomplete === true) return { action: "manual_reconciliation_required" };
    if (items.length === 0) return { action: "reconciliation_required" };
    if (items.length !== 1 || !matchesAttempt(items[0], attempt)) {
      return { action: "manual_reconciliation_required" };
    }
    order = items[0];
  } else if (attempt.state === "created" && attempt.provider_order_id) {
    return { action: "order_ready", orderId: attempt.provider_order_id };
  } else if (attempt.state === "completed") {
    return { action: "already_completed" };
  } else {
    return { action: "attempt_not_eligible" };
  }

  if (!matchesAttempt(order, attempt)) {
    await markReconciliationRequired(api, attempt.id, "provider_order_mismatch");
    return { action: "manual_reconciliation_required" };
  }
  try {
    return await persistOrder({ databaseApi: api, attempt, order });
  } catch {
    // The provider may have accepted the order. Retain receipt-based recovery.
    await markReconciliationRequired(api, attempt.id, "order_persist_failed").catch(() => {});
    return { action: "reconciliation_required" };
  }
}

export { matchesAttempt };
