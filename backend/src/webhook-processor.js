import { verifyWebhookSignature } from "./security.js";
import { createRazorpayWebhookDatabaseApi } from "./database/razorpay-webhook-api.js";
import { createRazorpayRefundWebhookDatabaseApi } from "./database/razorpay-refund-webhook-api.js";

/**
 * Process a verified Razorpay order.paid webhook atomically.
 * The caller must pass the exact raw request body.
 */
export async function processRazorpayWebhook({ pool, rawBody, signature, eventId, secret }) {
  if (!verifyWebhookSignature(rawBody, signature, secret)) {
    return { status: 400, body: "Invalid webhook signature" };
  }
  if (!eventId || typeof eventId !== "string" || eventId.length > 128) {
    return { status: 400, body: "Missing event ID" };
  }
  let event;
  try { event = JSON.parse(rawBody.toString("utf8")); }
  catch { return { status: 400, body: "Invalid JSON" }; }
  if (["refund.created", "refund.processed", "refund.failed"].includes(event.event)) {
    return processRefundWebhook({ pool, event, eventId });
  }
  if (event.event !== "order.paid") return { status: 200, body: "Event ignored" };
  const order = event.payload?.order?.entity;
  const payment = event.payload?.payment?.entity;
  if (!order?.id || !payment?.id || payment.order_id !== order.id || payment.status !== "captured"
      || !Number.isSafeInteger(payment.amount) || typeof payment.currency !== "string"
      || order.amount !== payment.amount || order.currency !== payment.currency) {
    return { status: 400, body: "Invalid payment event" };
  }

  const databaseApi = createRazorpayWebhookDatabaseApi({ pool });
  let result;
  try {
    result = await databaseApi.processCapturedPayment({
      eventId,
      orderId: order.id,
      paymentId: payment.id,
      amountPaise: payment.amount,
      currency: payment.currency,
    });
  } catch (error) {
    throw error;
  }
  const responses = {
    processed: { status: 200, body: "Webhook processed" },
    duplicate: { status: 200, body: "Duplicate event acknowledged" },
    already_verified: { status: 200, body: "Payment already verified" },
    conflicting_payment: { status: 200, body: "Conflicting captured payment recorded; manual reconciliation required" },
    amount_mismatch: { status: 200, body: "Payment event did not match an open PFA order" },
    state_rejected: { status: 200, body: "Payment state does not permit verification; manual review required" },
    order_not_linked: { status: 503, body: "Order is not linked yet; retry webhook delivery" },
    ambiguous_order: { status: 503, body: "Order mapping is ambiguous; manual reconciliation required" },
    invalid_mapping: { status: 503, body: "Order request mapping is invalid; manual reconciliation required" },
    request_missing: { status: 503, body: "Donation request is missing; manual reconciliation required" },
  };
  if (!result || !responses[result.action]) {
    throw new Error("Captured-payment database function returned an unsupported action.");
  }
  return responses[result.action];
}


/**
 * Reconcile signed Razorpay refund events. A failed gateway attempt is kept in
 * manual_review because PFA's donor policy still requires repayment; it is not
 * treated as a refusal or a closed refund request.
 */
async function processRefundWebhook({ pool, event, eventId }) {
  const refund = event.payload?.refund?.entity;
  if (!refund?.id || !/^rfnd_[A-Za-z0-9]+$/.test(refund.id)
      || !refund.payment_id || !/^pay_[A-Za-z0-9]+$/.test(refund.payment_id)
      || !Number.isSafeInteger(refund.amount) || refund.amount <= 0
      || refund.currency !== "INR"
      || !["pending", "processed", "failed"].includes(refund.status)) {
    return { status: 400, body: "Invalid refund event" };
  }
  const databaseApi = createRazorpayRefundWebhookDatabaseApi({ pool });
  const result = await databaseApi.processRefundEvent({
    eventId,
    eventType: event.event,
    refundId: refund.id,
    paymentId: refund.payment_id,
    amountPaise: refund.amount,
    currency: refund.currency,
    providerStatus: refund.status,
    failureCode: refund.error_code ?? refund.error_reason ?? null,
  });
  const responses = {
    processed: { status: 200, body: "Refund confirmed by Razorpay" },
    provider_pending: { status: 200, body: "Refund remains pending with Razorpay" },
    provider_failed: { status: 200, body: "Razorpay refund failed; PFA follow-up required" },
    already_succeeded: { status: 200, body: "Refund already confirmed" },
    duplicate: { status: 200, body: "Duplicate event acknowledged" },
    mapping_not_found: { status: 200, body: "Refund payment mapping not found; manual reconciliation required" },
    amount_mismatch: { status: 200, body: "Refund amount or payment did not match PFA ledger; manual reconciliation required" },
    payment_state_rejected: { status: 200, body: "Payment state does not permit refund reconciliation" },
    refund_not_authorised: { status: 200, body: "Refund does not match an authorised PFA refund request; manual reconciliation required" },
    retry_mapping: { status: 503, body: "Refund request mapping invalid; retry for reconciliation" },
    request_missing: { status: 503, body: "Donation request missing; retry for reconciliation" },
  };
  if (!result || !responses[result.action]) {
    throw new Error("Refund webhook database function returned an unsupported action.");
  }
  return responses[result.action];
}
