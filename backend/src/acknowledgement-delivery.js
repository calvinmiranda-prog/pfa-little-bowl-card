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
 * Function-only acknowledgement worker. The database login must be granted
 * EXECUTE on the three pfa_* functions and no direct table privileges.
 * Provider I/O occurs outside database transactions and must be idempotent.
 */
export async function processAcknowledgementOutbox({
  pool, deliver, batchSize = 10, maxAttempts = 8, now = () => new Date(),
}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A database function adapter is required.");
  if (typeof deliver !== "function") throw new TypeError("A delivery adapter is required.");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new RangeError("Invalid batch size.");
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) throw new RangeError("Invalid maximum attempts.");

  const claim = await pool.query(
    "SELECT * FROM private.pfa_claim_acknowledgement_batch($1::integer,$2::integer)",
    [batchSize, maxAttempts],
  );
  const claimed = claim.rows ?? [];
  const results = [];

  for (const item of claimed) {
    let outcome;
    try {
      const context = await pool.query(
        "SELECT * FROM private.pfa_get_acknowledgement_send_context($1::uuid,$2::uuid)",
        [item.outbox_id, item.claim_token],
      );
      const recipient = context.rows?.[0]?.recipient ?? null;
      const acknowledgementNumber = context.rows?.[0]?.acknowledgement_number ?? null;
      if (!recipient || !acknowledgementNumber) {
        outcome = { kind: "suppressed", errorCode: "consent_or_recipient_unavailable" };
      } else {
        await deliver({
          channel: item.channel,
          recipient,
          acknowledgementNumber,
          idempotencyKey: "pfa-ack-" + item.acknowledgement_id + "-" + item.channel,
        });
        outcome = { kind: "sent", errorCode: null };
      }
    } catch (error) {
      const attempt = Number(item.attempt_count);
      outcome = {
        kind: attempt >= maxAttempts ? "manual_review" : "retry",
        errorCode: safeErrorCode(error),
        retryAt: new Date(now().getTime() + retryDelayMs(attempt)),
      };
    }

    const finalised = await pool.query(
      "SELECT private.pfa_finalize_acknowledgement_delivery($1::uuid,$2::uuid,$3::text,$4::text,$5::timestamptz) AS status",
      [
        item.outbox_id,
        item.claim_token,
        outcome.kind,
        outcome.errorCode,
        outcome.kind === "retry" ? outcome.retryAt : null,
      ],
    );
    const status = finalised.rows?.[0]?.status ?? "unknown";
    results.push({
      outboxId: item.outbox_id,
      status: status === "failed" ? "retry_scheduled" : status,
    });
  }

  return { claimed: claimed.length, results };
}
