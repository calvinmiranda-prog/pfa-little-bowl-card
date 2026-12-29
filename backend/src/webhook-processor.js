import { verifyWebhookSignature, canTransitionPaymentToVerifiedPaid } from "./security.js";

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

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const seen = await client.query(
      "INSERT INTO public.webhook_events (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted) VALUES ('razorpay', $1, $2, true, 'received', $3::jsonb) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id",
      [eventId, event.event, JSON.stringify({ order_id: order.id, payment_id: payment.id, amount: payment.amount, currency: payment.currency })]
    );
    if (!seen.rowCount) {
      await client.query("COMMIT");
      return { status: 200, body: "Duplicate event acknowledged" };
    }
    // Match the provider-order path and the payment-status trigger's lock
    // order: donation request -> order attempt (when applicable) -> payment
    // transaction. The trigger updates the parent request after this ledger
    // row changes, so locking the ledger first can deadlock with order
    // persistence, which already holds the parent request.
    const identity = await client.query(
      `SELECT id, sponsor_day_request_id, flexible_donation_request_id
         FROM public.payment_transactions
        WHERE gateway = 'razorpay' AND gateway_order_id = $1`,
      [order.id]
    );
    if (identity.rowCount === 0) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Order is not linked yet; retry webhook delivery" };
    }
    if (identity.rowCount !== 1) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Order mapping is ambiguous; manual reconciliation required" };
    }
    const request = identity.rows[0];
    const requestTable = request.sponsor_day_request_id
      ? "sponsor_day_requests"
      : request.flexible_donation_request_id
        ? "flexible_donation_requests" : null;
    const requestId = request.sponsor_day_request_id ?? request.flexible_donation_request_id;
    if (!requestTable || !requestId) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Order request mapping is invalid; manual reconciliation required" };
    }
    const requestLock = await client.query(
      `SELECT id FROM public.${requestTable} WHERE id = $1 FOR UPDATE`,
      [requestId]
    );
    if (requestLock.rowCount !== 1) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Donation request is missing; manual reconciliation required" };
    }
    const tx = await client.query(
      "SELECT id, amount_paise, currency, status, gateway_payment_id FROM public.payment_transactions WHERE id = $1 AND gateway = 'razorpay' AND gateway_order_id = $2 FOR UPDATE",
      [request.id, order.id]
    );
    if (tx.rowCount === 0) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Order is not linked yet; retry webhook delivery" };
    }
    if (tx.rowCount !== 1) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Order mapping is ambiguous; manual reconciliation required" };
    }
    if (Number(tx.rows[0].amount_paise) !== payment.amount || tx.rows[0].currency !== payment.currency) {
      await client.query("UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1", [eventId]);
      await client.query("COMMIT");
      return { status: 200, body: "Payment event did not match an open PFA order" };
    }
    if (tx.rows[0].status === "verified_paid") {
      if (tx.rows[0].gateway_payment_id !== payment.id) {
        // Preserve both provider payment IDs in the restricted webhook ledger.
        // The first verified payment remains authoritative; never overwrite it.
        await client.query(
          `UPDATE public.webhook_events
              SET processing_status = 'rejected',
                  payload_redacted = payload_redacted || $2::jsonb,
                  processed_at = now()
            WHERE provider = 'razorpay' AND provider_event_id = $1`,
          [eventId, JSON.stringify({
            incident_type: "conflicting_captured_payment_id",
            existing_gateway_payment_id: tx.rows[0].gateway_payment_id,
            conflicting_gateway_payment_id: payment.id,
            reconciliation_required: true,
          })]
        );
        // Append a separate restricted incident record. The unique provider +
        // conflicting payment ID constraint makes distinct event replays
        // idempotent without changing the original payment ledger.
        await client.query(
          `INSERT INTO public.payment_reconciliation_incidents
             (provider, provider_event_id, payment_transaction_id, gateway_order_id,
              original_gateway_payment_id, conflicting_gateway_payment_id,
              amount_paise, currency, incident_type)
           VALUES ('razorpay', $1, $2, $3, $4, $5, $6, $7,
                   'conflicting_captured_payment_id')
           ON CONFLICT DO NOTHING`,
          [eventId, tx.rows[0].id, order.id, tx.rows[0].gateway_payment_id,
            payment.id, payment.amount, payment.currency]
        );
        await client.query("COMMIT");
        return { status: 200, body: "Conflicting captured payment recorded; manual reconciliation required" };
      }
      await client.query("UPDATE public.webhook_events SET processing_status = 'processed', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1", [eventId]);
      await client.query(
        `UPDATE public.payment_order_attempts
            SET state = 'completed', reconciled_at = now(), updated_at = now()
          WHERE payment_transaction_id = $1 AND provider_order_id = $2
            AND state IN ('creating','created','reconciliation_required')`,
        [tx.rows[0].id, order.id]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Payment already verified" };
    }
    if (!canTransitionPaymentToVerifiedPaid(tx.rows[0].status)) {
      await client.query("UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1", [eventId]);
      await client.query("COMMIT");
      return { status: 200, body: "Payment state does not permit verification; manual review required" };
    }
    await client.query("UPDATE public.webhook_events SET processing_status = 'processed', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1", [eventId]);
    await client.query(
      "UPDATE public.payment_transactions SET gateway_payment_id = $1, gateway_event_id = $2, status = 'verified_paid', verification_source = 'gateway_webhook', verified_at = now() WHERE id = $3",
      [payment.id, eventId, tx.rows[0].id]
    );
    await client.query(
      `UPDATE public.payment_order_attempts
          SET state = 'completed', reconciled_at = now(), updated_at = now()
        WHERE payment_transaction_id = $1 AND provider_order_id = $2
          AND state IN ('creating','created','reconciliation_required')`,
      [tx.rows[0].id, order.id]
    );
    await client.query("COMMIT");
    return { status: 200, body: "Webhook processed" };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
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

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const seen = await client.query(
      "INSERT INTO public.webhook_events (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted) VALUES ('razorpay', $1, $2, true, 'received', $3::jsonb) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id",
      [eventId, event.event, JSON.stringify({
        refund_id: refund.id, payment_id: refund.payment_id,
        amount: refund.amount, currency: refund.currency, status: refund.status,
      })]
    );
    if (!seen.rowCount) {
      await client.query("COMMIT");
      return { status: 200, body: "Duplicate event acknowledged" };
    }

    const identity = await client.query(
      `SELECT id, sponsor_day_request_id, flexible_donation_request_id
         FROM public.payment_transactions
        WHERE gateway = 'razorpay' AND gateway_payment_id = $1`,
      [refund.payment_id]
    );
    if (identity.rowCount !== 1) {
      await client.query(
        "UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
        [eventId]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Refund payment mapping not found; manual reconciliation required" };
    }

    const paymentIdentity = identity.rows[0];
    const requestTable = paymentIdentity.sponsor_day_request_id
      ? "sponsor_day_requests"
      : paymentIdentity.flexible_donation_request_id
        ? "flexible_donation_requests" : null;
    const requestId = paymentIdentity.sponsor_day_request_id
      ?? paymentIdentity.flexible_donation_request_id;
    if (!requestTable || !requestId) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Refund request mapping invalid; retry for reconciliation" };
    }

    // Keep the global lock order: donation request -> payment -> refund request.
    const parent = await client.query(
      `SELECT id FROM public.${requestTable} WHERE id = $1 FOR UPDATE`,
      [requestId]
    );
    if (parent.rowCount !== 1) {
      await client.query("ROLLBACK");
      return { status: 503, body: "Donation request missing; retry for reconciliation" };
    }
    const paymentRow = await client.query(
      `SELECT id, amount_paise, currency, status, gateway_payment_id
         FROM public.payment_transactions
        WHERE id = $1 AND gateway = 'razorpay' FOR UPDATE`,
      [paymentIdentity.id]
    );
    if (paymentRow.rowCount !== 1
        || paymentRow.rows[0].gateway_payment_id !== refund.payment_id
        || Number(paymentRow.rows[0].amount_paise) !== refund.amount
        || paymentRow.rows[0].currency !== refund.currency) {
      await client.query(
        "UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
        [eventId]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Refund amount or payment did not match PFA ledger; manual reconciliation required" };
    }
    if (!["verified_paid", "refunded"].includes(paymentRow.rows[0].status)) {
      await client.query(
        "UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
        [eventId]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Payment state does not permit refund reconciliation" };
    }

    const refundRow = await client.query(
      `SELECT id, amount_paise, currency, status, provider_refund_id, refund_method
         FROM public.payment_refund_requests
        WHERE payment_transaction_id = $1 FOR UPDATE`,
      [paymentIdentity.id]
    );
    if (refundRow.rowCount !== 1
        || refundRow.rows[0].refund_method !== "gateway"
        || Number(refundRow.rows[0].amount_paise) !== refund.amount
        || refundRow.rows[0].currency !== refund.currency
        || (refundRow.rows[0].provider_refund_id
            && refundRow.rows[0].provider_refund_id !== refund.id)) {
      await client.query(
        "UPDATE public.webhook_events SET processing_status = 'rejected', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
        [eventId]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Refund does not match an authorised PFA refund request; manual reconciliation required" };
    }

    const current = refundRow.rows[0];
    if (current.status === "succeeded") {
      await client.query(
        "UPDATE public.webhook_events SET processing_status = 'processed', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
        [eventId]
      );
      await client.query("COMMIT");
      return { status: 200, body: "Refund already confirmed" };
    }

    const nextStatus = refund.status === "processed"
      ? "succeeded"
      : refund.status === "pending"
        ? (current.status === "manual_review" ? "manual_review" : "provider_pending")
        : "manual_review";
    const eventType = refund.status === "processed"
      ? "provider_succeeded"
      : refund.status === "pending" ? "provider_pending" : "provider_failed";

    await client.query(
      `UPDATE public.payment_refund_requests
          SET status = $2, provider_refund_id = $3, provider_status = $4,
              provider_failure_code = $5,
              completed_at = CASE WHEN $2 = 'succeeded' THEN now() ELSE completed_at END,
              completion_evidence_ref = CASE WHEN $2 = 'succeeded'
                THEN 'razorpay_webhook:' || $6 ELSE completion_evidence_ref END,
              updated_at = now()
        WHERE id = $1`,
      [current.id, nextStatus, refund.id, refund.status,
        refund.error_code ?? refund.error_reason ?? null, eventId]
    );
    await client.query(
      `INSERT INTO public.payment_refund_events
         (refund_request_id, event_type, previous_status, new_status,
          provider_event_id, evidence_reference, metadata_redacted)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [current.id, eventType, current.status, nextStatus, eventId,
        'razorpay_webhook:' + eventId,
        JSON.stringify({ refund_id: refund.id, provider_status: refund.status,
          amount_paise: refund.amount, currency: refund.currency })]
    );
    if (nextStatus === "succeeded" && paymentRow.rows[0].status !== "refunded") {
      await client.query(
        "UPDATE public.payment_transactions SET status = 'refunded' WHERE id = $1",
        [paymentIdentity.id]
      );
    }
    await client.query(
      "UPDATE public.webhook_events SET processing_status = 'processed', processed_at = now() WHERE provider = 'razorpay' AND provider_event_id = $1",
      [eventId]
    );
    await client.query("COMMIT");
    return {
      status: 200,
      body: nextStatus === "succeeded"
        ? "Refund confirmed by Razorpay"
        : nextStatus === "provider_pending"
          ? "Refund remains pending with Razorpay"
          : "Razorpay refund failed; PFA follow-up required",
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
