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

const CURRENT_RECIPIENT_SQL =
  "SELECT CASE WHEN o.channel='email' THEN nullif(btrim(coalesce(r.email,f.email)), '') " +
  "ELSE nullif(btrim(coalesce(r.phone,f.phone)), '') END AS recipient " +
  "FROM public.acknowledgement_delivery_outbox o " +
  "JOIN public.acknowledgements a ON a.id=o.acknowledgement_id " +
  "JOIN public.payment_transactions p ON p.id=a.payment_transaction_id " +
  "LEFT JOIN public.sponsor_day_requests r ON r.id=p.sponsor_day_request_id " +
  "LEFT JOIN public.flexible_donation_requests f ON f.id=p.flexible_donation_request_id " +
  "LEFT JOIN LATERAL (SELECT c.consented FROM public.communication_consents c " +
  "WHERE c.purpose='receipt' AND c.channel=o.channel AND " +
  "((p.sponsor_day_request_id IS NOT NULL AND c.sponsor_day_request_id=p.sponsor_day_request_id) OR " +
  "(p.flexible_donation_request_id IS NOT NULL AND c.flexible_donation_request_id=p.flexible_donation_request_id)) " +
  "ORDER BY c.event_at DESC,c.id DESC LIMIT 1) consent ON true " +
  "WHERE o.id=$1 AND o.claim_token=$2 AND o.status='sending' " +
  "AND p.status='verified_paid' AND consent.consented IS TRUE " +
  "AND CASE WHEN o.channel='email' THEN nullif(btrim(coalesce(r.email,f.email)), '') " +
  "ELSE nullif(btrim(coalesce(r.phone,f.phone)), '') END IS NOT NULL";

/**
 * Bounded outbox worker core. The injected provider adapter must support
 * idempotency keys. Consent and recipient are re-read immediately before send.
 * A per-claim token prevents an expired worker from finalising a newer claim.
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
      "next_attempt_at=now(), updated_at=now(), last_error_code='worker_lease_expired', claimed_at=null, claim_token=null " +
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
    if (rows.rows.length) {
      const claimedRows = await client.query(
        "UPDATE public.acknowledgement_delivery_outbox " +
        "SET status='sending', attempt_count=attempt_count+1, claimed_at=clock_timestamp(), " +
        "claim_token=gen_random_uuid(), updated_at=now(), last_error_code=null " +
        "WHERE id=ANY($1::uuid[]) AND status IN ('queued','failed') " +
        "RETURNING id, claim_token, attempt_count",
        [rows.rows.map(row => row.outbox_id)]
      );
      const claimById = new Map(claimedRows.rows.map(row => [row.id, row]));
      claimed = rows.rows.flatMap(row => {
        const claim = claimById.get(row.outbox_id);
        return claim ? [{ ...row, claimToken: claim.claim_token, attempt_count: claim.attempt_count }] : [];
      });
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
    const attempt = Number(item.attempt_count);
    let deliveryError = null;
    let recipient = null;
    try {
      const current = await pool.query(CURRENT_RECIPIENT_SQL, [item.outbox_id, item.claimToken]);
      recipient = current.rows[0]?.recipient ?? null;
      if (!recipient) {
        deliveryError = Object.assign(new Error("Current receipt consent or recipient is unavailable."), {
          code: "consent_or_recipient_unavailable",
          terminal: true,
        });
      } else {
        await deliver({
          channel: item.channel,
          recipient,
          acknowledgementNumber: item.acknowledgement_number,
          idempotencyKey: "pfa-ack-" + item.acknowledgement_id + "-" + item.channel,
        });
      }
    } catch (error) {
      deliveryError = error;
    }

    const finalizer = await pool.connect();
    try {
      await finalizer.query("BEGIN");
      if (!deliveryError) {
        const updated = await finalizer.query(
          "UPDATE public.acknowledgement_delivery_outbox SET status='sent', sent_at=now(), updated_at=now(), claimed_at=null, claim_token=null, last_error_code=null WHERE id=$1 AND status='sending' AND claim_token=$2",
          [item.outbox_id, item.claimToken]
        );
        if (updated.rowCount) {
          await finalizer.query("UPDATE public.acknowledgements SET delivery_status='sent' WHERE id=$1", [item.acknowledgement_id]);
          results.push({ outboxId: item.outbox_id, status: "sent" });
        } else {
          results.push({ outboxId: item.outbox_id, status: "claim_lost" });
        }
        await finalizer.query("COMMIT");
      } else if (deliveryError.terminal) {
        const updated = await finalizer.query(
          "UPDATE public.acknowledgement_delivery_outbox SET status='manual_review', claimed_at=null, claim_token=null, last_error_code=$3, updated_at=now() WHERE id=$1 AND status='sending' AND claim_token=$2",
          [item.outbox_id, item.claimToken, safeErrorCode(deliveryError)]
        );
        if (updated.rowCount) {
          await finalizer.query("UPDATE public.acknowledgements SET delivery_status='manual' WHERE id=$1", [item.acknowledgement_id]);
          results.push({ outboxId: item.outbox_id, status: "manual_review" });
        } else {
          results.push({ outboxId: item.outbox_id, status: "claim_lost" });
        }
        await finalizer.query("COMMIT");
      } else {
        const terminal = attempt >= maxAttempts;
        const retryAt = new Date(now().getTime() + retryDelayMs(attempt));
        const updated = await finalizer.query(
          "UPDATE public.acknowledgement_delivery_outbox SET status=$3, next_attempt_at=$4, claimed_at=null, claim_token=null, last_error_code=$5, updated_at=now() WHERE id=$1 AND status='sending' AND claim_token=$2",
          [item.outbox_id, item.claimToken, terminal ? "manual_review" : "failed", retryAt, safeErrorCode(deliveryError)]
        );
        if (updated.rowCount) {
          if (terminal) await finalizer.query("UPDATE public.acknowledgements SET delivery_status='manual' WHERE id=$1", [item.acknowledgement_id]);
          results.push({ outboxId: item.outbox_id, status: terminal ? "manual_review" : "retry_scheduled" });
        } else {
          results.push({ outboxId: item.outbox_id, status: "claim_lost" });
        }
        await finalizer.query("COMMIT");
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
