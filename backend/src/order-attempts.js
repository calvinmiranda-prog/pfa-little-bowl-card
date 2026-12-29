import { randomUUID } from "node:crypto";
import { hashIdempotencyKey, decideOrderAttempt } from "./idempotency.js";

const REQUESTS = Object.freeze({
  sponsor_day: { table: "sponsor_day_requests", fk: "sponsor_day_request_id" },
  flexible_donation: { table: "flexible_donation_requests", fk: "flexible_donation_request_id" },
});

/** Claims one durable order attempt in a short PostgreSQL transaction. */
export async function claimOrderAttempt({ pool, requestType, requestId, idempotencyKey, minimumOnlineAmountPaise = 100 }) {
  const mapping = REQUESTS[requestType];
  if (!mapping) return { action: "invalid_request" };
  let keyHash;
  try { keyHash = hashIdempotencyKey(idempotencyKey); }
  catch { return { action: "invalid_idempotency_key" }; }

  if (!Number.isSafeInteger(minimumOnlineAmountPaise) || minimumOnlineAmountPaise < 100) {
    return { action: "payment_policy_not_configured" };
  }

  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    const requestResult = await client.query(
      `SELECT id, amount_paise, currency FROM public.${mapping.table} WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    if (!requestResult.rowCount) {
      await client.query("ROLLBACK"); inTransaction = false;
      return { action: "not_found" };
    }
    const amountPaise = Number(requestResult.rows[0].amount_paise);
    const currency = requestResult.rows[0].currency;
    if (!Number.isSafeInteger(amountPaise) || amountPaise < minimumOnlineAmountPaise || currency !== "INR") {
      await client.query("ROLLBACK"); inTransaction = false;
      return { action: "ineligible_amount" };
    }

    const request = { requestType, requestId, amountPaise, currency };
    const sameKeyResult = await client.query(
      `SELECT id, request_type, request_id, amount_paise, currency, state,
              provider_order_id, payment_transaction_id, provider_receipt
         FROM public.payment_order_attempts
        WHERE idempotency_key_hash = $1 FOR UPDATE`,
      [keyHash],
    );
    const activeResult = await client.query(
      `SELECT id, request_type, request_id, amount_paise, currency, state,
              provider_order_id, payment_transaction_id, provider_receipt
         FROM public.payment_order_attempts
        WHERE request_type = $1 AND request_id = $2
          AND state IN ('creating','created','reconciliation_required')
        LIMIT 1 FOR UPDATE`,
      [requestType, requestId],
    );
    const same = sameKeyResult.rows[0] ?? null;
    const active = activeResult.rows[0] ?? null;
    const decision = decideOrderAttempt({ sameKeyAttempt: same, activeAttempt: active, request });
    if (decision.action !== "claim_new_attempt") {
      await client.query("COMMIT"); inTransaction = false;
      const selected = same ?? active;
      return {
        ...decision,
        attemptId: decision.attemptId ?? selected?.id,
        requestType: selected?.request_type,
        requestId: selected?.request_id,
        amountPaise: selected ? Number(selected.amount_paise) : amountPaise,
        currency: selected?.currency ?? currency,
        state: selected?.state,
        providerOrderId: selected?.provider_order_id,
        paymentTransactionId: selected?.payment_transaction_id,
        receipt: selected?.provider_receipt,
      };
    }

    const transactionResult = await client.query(
      `INSERT INTO public.payment_transactions
         (${mapping.fk}, gateway, amount_paise, currency, status, payment_method)
       VALUES ($1, 'razorpay', $2, $3, 'created', 'online') RETURNING id`,
      [requestId, amountPaise, currency],
    );
    const paymentTransactionId = transactionResult.rows[0].id;
    const receipt = "pfa_" + randomUUID().replaceAll("-", "");
    const attemptResult = await client.query(
      `INSERT INTO public.payment_order_attempts
         (request_type, request_id, idempotency_key_hash, payment_transaction_id,
          amount_paise, currency, provider_receipt, state)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'creating')
       RETURNING id, provider_receipt, state`,
      [requestType, requestId, keyHash, paymentTransactionId, amountPaise, currency, receipt],
    );
    await client.query("COMMIT"); inTransaction = false;
    return {
      action: "claimed", attemptId: attemptResult.rows[0].id,
      requestType, requestId, paymentTransactionId,
      receipt: attemptResult.rows[0].provider_receipt,
      amountPaise, currency, state: attemptResult.rows[0].state,
    };
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") return { action: "claim_race_conflict" };
    throw error;
  } finally { client.release(); }
}
