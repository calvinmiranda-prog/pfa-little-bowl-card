/**
 * Razorpay provider-order orchestration for a previously claimed attempt.
 *
 * The caller supplies a provider adapter so tests can use fakes. This module
 * never creates a replacement order during recovery: reconciliation_required
 * only performs a receipt lookup.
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

async function persistOrder({ pool, attempt, order }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Use the same parent-request -> attempt -> payment lock order as
    // claimOrderAttempt. Locking the attempt first can deadlock against a
    // concurrent claim that holds the request row while waiting for the attempt.
    const identity = await client.query(
      `SELECT request_type, request_id
         FROM public.payment_order_attempts WHERE id = $1`,
      [attempt.id],
    );
    if (identity.rowCount !== 1) throw new Error("Order attempt disappeared during provider reconciliation.");
    const requestTable = identity.rows[0].request_type === "sponsor_day"
      ? "sponsor_day_requests"
      : identity.rows[0].request_type === "flexible_donation"
        ? "flexible_donation_requests" : null;
    if (!requestTable) throw new Error("Order attempt has an unsupported request type.");
    const requestLock = await client.query(
      `SELECT id FROM public.${requestTable} WHERE id = $1 FOR UPDATE`,
      [identity.rows[0].request_id],
    );
    if (requestLock.rowCount !== 1) throw new Error("Donation request disappeared during provider reconciliation.");
    const locked = await client.query(
      `SELECT id, state, provider_order_id, payment_transaction_id
         FROM public.payment_order_attempts WHERE id = $1 FOR UPDATE`,
      [attempt.id],
    );
    if (locked.rowCount !== 1) throw new Error("Order attempt disappeared during provider reconciliation.");
    const current = locked.rows[0];

    if (current.provider_order_id && current.provider_order_id !== order.id) {
      throw new Error("Attempt already references a different provider order.");
    }
    if (current.state === "completed") {
      await client.query("COMMIT");
      return { action: "already_completed", orderId: current.provider_order_id };
    }
    if (!["creating", "reconciliation_required", "created"].includes(current.state)) {
      throw new Error("Attempt state does not permit provider order attachment.");
    }

    // Lock the ledger row as well as the attempt. A webhook can verify the
    // payment while the provider-order response is being persisted.
    const payment = await client.query(
      `SELECT status, gateway_order_id
         FROM public.payment_transactions
        WHERE id = $1 AND gateway = 'razorpay'
        FOR UPDATE`,
      [current.payment_transaction_id],
    );
    if (payment.rowCount !== 1) throw new Error("Payment transaction disappeared during order attachment.");
    const paymentStatus = payment.rows[0].status;
    const alreadyVerified = paymentStatus === "verified_paid";

    if (alreadyVerified) {
      if (payment.rows[0].gateway_order_id !== order.id) {
        throw new Error("Verified payment is linked to a different provider order.");
      }
    } else {
      const ledgerUpdate = await client.query(
        `UPDATE public.payment_transactions
            SET gateway_order_id = $1, status = 'pending'
          WHERE id = $2 AND gateway = 'razorpay'
            AND status IN ('created','verification_required','pending')
          RETURNING id`,
        [order.id, current.payment_transaction_id],
      );
      if (ledgerUpdate.rowCount !== 1) {
        throw new Error("Payment transaction is not in a state that permits order attachment.");
      }
    }

    const nextState = alreadyVerified ? "completed" : "created";
    const updated = await client.query(
      `UPDATE public.payment_order_attempts
          SET provider_order_id = $1, state = $2, reconciled_at = now()
        WHERE id = $3 AND state IN ('creating','reconciliation_required','created')
        RETURNING id`,
      [order.id, nextState, attempt.id],
    );
    if (updated.rowCount !== 1) throw new Error("Could not attach recovered provider order.");
    await client.query("COMMIT");
    return alreadyVerified
      ? { action: "already_completed", orderId: order.id }
      : { action: "order_ready", orderId: order.id };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function markReconciliationRequired(pool, attemptId, errorCode = "provider_result_uncertain") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Match claimOrderAttempt's request -> attempt -> payment lock order.
    const identity = await client.query(
      `SELECT request_type, request_id
         FROM public.payment_order_attempts WHERE id = $1`,
      [attemptId],
    );
    if (identity.rowCount !== 1) {
      await client.query("COMMIT");
      return;
    }
    const requestTable = identity.rows[0].request_type === "sponsor_day"
      ? "sponsor_day_requests"
      : identity.rows[0].request_type === "flexible_donation"
        ? "flexible_donation_requests" : null;
    if (!requestTable) throw new Error("Order attempt has an unsupported request type.");
    await client.query(
      `SELECT id FROM public.${requestTable} WHERE id = $1 FOR UPDATE`,
      [identity.rows[0].request_id],
    );
    const locked = await client.query(
      `SELECT state, payment_transaction_id
         FROM public.payment_order_attempts
        WHERE id = $1 FOR UPDATE`,
      [attemptId],
    );
    if (locked.rowCount !== 1 || locked.rows[0].state !== "creating") {
      await client.query("COMMIT");
      return;
    }
    await client.query(
      `UPDATE public.payment_order_attempts
          SET state = 'reconciliation_required', last_error_code = $2, updated_at = now()
        WHERE id = $1 AND state = 'creating'`,
      [attemptId, String(errorCode).slice(0, 80)],
    );
    // Preserve verified_paid and other terminal states. The attempt and
    // ledger move together so a partial failure cannot split their statuses.
    await client.query(
      `UPDATE public.payment_transactions
          SET status = 'verification_required'
        WHERE id = $1 AND status = 'created'`,
      [locked.rows[0].payment_transaction_id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function createOrRecoverOrder({ pool, provider, attempt, freshClaim = false }) {
  if (!attempt?.id || !attempt.provider_receipt || !attempt.payment_transaction_id) {
    throw new TypeError("A persisted order attempt is required.");
  }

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
      await markReconciliationRequired(pool, attempt.id);
      return { action: "reconciliation_required" };
    }
  } else if (attempt.state === "creating" || attempt.state === "reconciliation_required") {
    // A process may crash after the provider accepted the create request but
    // before the DB was updated. A later request must never POST again.
    if (attempt.state === "creating") {
      // Treat a stale in-flight create as uncertain in one transaction,
      // including the ledger status. If that transaction fails, do not
      // continue to provider lookup with an unrecorded state change.
      try {
        await markReconciliationRequired(pool, attempt.id, "stale_create_recovery");
      } catch {
        return { action: "reconciliation_required" };
      }
    }
    let results;
    try {
      results = await provider.getOrdersByReceipt(attempt.provider_receipt);
    } catch {
      return { action: "reconciliation_required" };
    }
    const items = Array.isArray(results?.items) ? results.items : [];
    if (results?.incomplete === true) {
      return { action: "manual_reconciliation_required" };
    }
    // A zero-result lookup can race the original provider POST still in flight.
    // Keep it retryable and blocked; never create a replacement order.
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
    await markReconciliationRequired(pool, attempt.id, "provider_order_mismatch");
    return { action: "manual_reconciliation_required" };
  }

  try {
    return await persistOrder({ pool, attempt, order });
  } catch {
    // Provider may have created the order even though our DB write failed.
    // Leave the persisted receipt as the only recovery key; never create anew.
    await markReconciliationRequired(pool, attempt.id, "order_persist_failed").catch(() => {});
    return { action: "reconciliation_required" };
  }
}

export { matchesAttempt };
