# PFA Razorpay order idempotency — implementation gate

Status: engineering contract / draft. Not an executable migration and not approval to deploy.

## Verified baseline

- GitHub Actions run #48 passed on 2026-12-28.
- The run installed backend dependencies, syntax-checked server.js, security.js and idempotency.js, then ran `npm test`.
- The pure helper tests cover key validation/hash, same-key replay, request/amount mismatch, active-attempt exclusion, uncertain states and terminal states.
- The current HTTP order route does not yet call the helper and does not yet use `payment_order_attempts`. Therefore these tests do not establish HTTP/database concurrency safety.

## Required order-creation transaction

1. Require an `Idempotency-Key` header. Validate 32–128 URL-safe characters and store only SHA-256 digest bytes.
2. Begin a PostgreSQL transaction and lock the selected donation request row with `FOR UPDATE`. Re-read amount and currency from the database; never accept either from the browser.
3. Look up the idempotency digest. If found, require exact request type, request ID, amount and currency match:
   - `created`: return the already-linked provider order.
   - `creating` or `reconciliation_required`: do not create another order; enter recovery/wait path.
   - `completed`: return a safe already-completed response, not a fresh checkout.
   - `failed_confirmed`: return terminal/retry-not-authorised response.
4. If the digest is new, reject if another active attempt exists for the same donation request.
5. Insert the payment ledger row and `payment_order_attempts` row, including deterministic unique provider receipt, in the same DB transaction. Commit before calling Razorpay.
6. Call Razorpay outside the DB transaction. Attach the returned order ID and move attempt to `created` in a short DB transaction.
7. If the provider response is uncertain (timeout, connection reset, or DB write failure after provider success), move to `reconciliation_required` when possible. Never create a second receipt/order automatically.

## Recovery requirements

- Query Razorpay orders by the persisted receipt.
- Require exactly one matching order and validate receipt, amount, currency and PFA transaction/request metadata before attaching it.
- Zero matches is not sufficient evidence to create another order automatically after an uncertain request.
- Multiple matches or any metadata mismatch must block checkout and raise a manual reconciliation case.
- Record provider error codes only; do not persist secrets or unnecessary donor payload.

## Webhook transaction

- Keep webhook event insertion, payment ledger verification and attempt transition to `completed` in one PostgreSQL transaction.
- A duplicate event must be acknowledged without repeating financial effects.
- If the payment/order mapping is missing or ambiguous, roll back event deduplication so provider retry remains possible, or persist a separately designed durable reconciliation queue.
- Preserve the existing rule: checkout signature verification alone does not mark a donation paid; the verified webhook is authoritative.

## Required tests before staging

- Same key / same request under concurrent HTTP requests creates exactly one attempt and one provider order.
- Same key / different request or amount returns conflict.
- Different keys / same request cannot create parallel active attempts.
- Provider timeout after successful order creation recovers by receipt without creating a second order.
- Provider timeout before order creation remains blocked until a safe provider-side reconciliation outcome.
- Database failure after provider success is recoverable.
- Duplicate webhook delivery produces one ledger transition and one completed attempt.
- Wrong order receipt, amount, currency, transaction metadata, or ambiguous provider results never verify a donation.
- RLS and grants tested using the intended dedicated non-superuser, non-BYPASSRLS database identity.

## Explicit non-goals until approved

No migration execution, database role/grant/policy changes, Razorpay credentials, staging payment, production deployment, public DNS change, PR merge, or live payment activation.
