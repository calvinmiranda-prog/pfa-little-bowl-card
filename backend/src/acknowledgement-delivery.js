const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;

function retryDelayMs(attempt) {
  return Math.min(RETRY_BASE_MS * (2 ** Math.max(0, attempt - 1)), RETRY_MAX_MS);
}

function safeErrorCode(error) {
  const raw = typeof error?.code === "string" ? error.code
    : typeof error?.name === "string" ? error.name : "delivery_failed";
  return raw.toLowerCase().replace(/[^a-z0-9_.-]/g, "_").slice(0, 80) || "delivery_failed";
}

/**
 * Bounded outbox worker core. The injected provider adapter must support
 * idempotency keys. Recipient details are never returned in result objects.
 */
export async function processAcknowledgementOutbox({
  pool, deliver, batchSize = 10, maxAttempts = 8, now = () => new Date(),
}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A database pool is required.");
  if (typeof deliver !== "function") throw new TypeError("A delivery adapter is required.");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError("Invalid batch size.");
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new RangeError("Invalid maximum attempts.");

  const client = await pool.connect();
  let claimed = [];
  try {
    await client.query("BEGIN");
    await client.query(
      "WITH expired AS ( " +
      "UPDATE public.acknowledgement_delivery_outbox " +
      "SET status=CASE WHEN attempt_count >= $1 THEN 'manual_review' ELSE 'failed' END, " +
      "next_attempt_at=now(), updated_at=now(), last_error_code='worker_lease_expired', claimed_at=null " +
      "WHERE status='sending' AND claimed_at < now() - interval '10 minutes' " +
      "RETURNING acknowledgement_id, status " +
      ") UPDATE public.acknowledgements a SET delivery_status='manual' " +
      "FROM expired e WHERE e.acknowledgement_id=a.id AND e.status='manual_review'",
      [maxAttempts]
    );
    const rows = await client.query(
      "SELECT o.id AS outbox_id, o.acknowledgement_id, o.channel, o.attempt_count, a.acknowledgement_number, coalesce(r.email,f.email) AS email, coalesce(r.phone,f.phone) AS phone " +
      "FROM public.acknowledgement_delivery_outbox o " +
      "JOIN public.acknowledgements a ON a.id=o.acknowledgement_id " +
      "JOIN public.payment_transactions p ON p.id=a.payment_transaction_id " +
      "LEFT JOIN public.sponsor_day_requests r ON r.id=p.sponsor_day_request_id " +
      "LEFT JOIN public.flexible_donation_requests f ON f.id=p.flexible_donation_request_id " +
      "WHERE o.status IN ('queued','failed') AND o.next_attempt_at<=now() AND p.status='verified_paid' " +
      "AND ((o.channel='email' AND nullif(btrim(coalesce(r.email,f.email)), '') IS NOT NULL AND " +
      "((p.sponsor_day_request_id IS NOT NULL AND (SELECT c.consented FROM public.communication_consents c WHERE c.sponsor_day_request_id=p.sponsor_day_request_id AND c.channel='email' AND c.purpose='receipt' ORDER BY c.event_at DESC,c.id DESC LIMIT 1)=true) OR " +
      "(p.flexible_donation_request_id IS NOT NULL AND (SELECT c.consented FROM public.communication_consents c WHERE c.flexible_donation_request_id=p.flexible_donation_request_id AND c.channel='email' AND c.purpose='receipt' ORDER BY c.event_at DESC,c.id DESC LIMIT 1)=true))) OR " +
      "(o.channel='whatsapp' AND nullif(btrim(coalesce(r.phone,f.phone)), '') IS NOT NULL AND " +
      "((p.sponsor_day_request_id IS NOT NULL AND (SELECT c.consented FROM public.communication_consents c WHERE c.sponsor_day_request_id=p.sponsor_day_request_id AND c.channel='whatsapp' AND c.purpose='receipt' ORDER BY c.event_at DESC,c.id DESC LIMIT 1)=true) OR " +
      "(p.flexible_donation_request_id IS NOT NULL AND (SELECT c.consented FROM public.communication_consents c WHERE c.flexible_donation_request_id=p.flexible_donation_request_id AND c.channel='whatsapp' AND c.purpose='receipt' ORDER BY c.event_at DESC,c.id DESC LIMIT 1)=true)))) " +
      "ORDER BY o.created_at,o.id LIMIT $1 FOR UPDATE OF o SKIP LOCKED",
      [batchSize]
    );
    claimed = rows.rows.map(row => ({ ...row, recipient: row.channel === "email" ? row.email : row.phone }));
    if (claimed.length) {
      await client.query(
        "UPDATE public.acknowledgement_delivery_outbox SET status='sending', attempt_count=attempt_count+1, claimed_at=now(), updated_at=now(), last_error_code=null WHERE id=ANY($1::uuid[])",
        [claimed.map(row => row.outbox_id)]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  const results = [];
  for (const item of claimed) {
    const attempt = Number(item.attempt_count) + 1;
    let deliveryError = null;
    try {
      await deliver({
        channel: item.channel,
        recipient: item.recipient,
        acknowledgementNumber: item.acknowledgement_number,
        idempotencyKey: "pfa-ack-" + item.acknowledgement_id + "-" + item.channel,
      });
    } catch (error) {
      deliveryError = error;
    }

    // Persist the outbox and acknowledgement state atomically. A database
    // failure after provider acceptance is allowed to bubble up; lease recovery
    // retries with the same provider idempotency key.
    const finalizer = await pool.connect();
    try {
      await finalizer.query("BEGIN");
      if (!deliveryError) {
        await finalizer.query(
          "UPDATE public.acknowledgement_delivery_outbox SET status='sent', sent_at=now(), updated_at=now(), claimed_at=null, last_error_code=null WHERE id=$1 AND status='sending'",
          [item.outbox_id]
        );
        await finalizer.query("UPDATE public.acknowledgements SET delivery_status='sent' WHERE id=$1", [item.acknowledgement_id]);
        await finalizer.query("COMMIT");
        results.push({ outboxId: item.outbox_id, status: "sent" });
      } else {
        const terminal = attempt >= maxAttempts;
        const retryAt = new Date(now().getTime() + retryDelayMs(attempt));
        await finalizer.query(
          "UPDATE public.acknowledgement_delivery_outbox SET status=$2, next_attempt_at=$3, claimed_at=null, last_error_code=$4, updated_at=now() WHERE id=$1 AND status='sending'",
          [item.outbox_id, terminal ? "manual_review" : "failed", retryAt, safeErrorCode(deliveryError)]
        );
        if (terminal) await finalizer.query("UPDATE public.acknowledgements SET delivery_status='manual' WHERE id=$1", [item.acknowledgement_id]);
        await finalizer.query("COMMIT");
        results.push({ outboxId: item.outbox_id, status: terminal ? "manual_review" : "retry_scheduled" });
      }
    } catch (error) {
      await finalizer.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      finalizer.release();
    }
  }
  return { claimed: claimed.length, results };
}
