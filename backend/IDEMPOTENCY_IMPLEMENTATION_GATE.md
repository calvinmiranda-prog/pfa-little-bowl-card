# PFA Razorpay order idempotency — implementation gate

Status: implemented in the isolated backend branch and validated by disposable PostgreSQL CI. This is not approval to deploy or migrate PFA.

## Verified baseline

- GitHub Actions push run #52403501588 and pull-request run #52403507423 passed on commit `1a2f8a1d14e938d45fa79db69fc698eab3a4008c`.
- CI installs backend dependencies, syntax-checks the service modules, applies the review schema plus additive idempotency and restricted-role SQL to disposable PostgreSQL 17, asserts privilege boundaries, exercises the payment flow under `pfa_payment_runtime`, and runs `npm test`.
- The HTTP order route calls `claimOrderAttempt` and `createOrRecoverOrder`; it requires an idempotency key, claims the ledger/attempt before the provider call, reuses a stored order on replay, and blocks uncertain provider outcomes for reconciliation.
- PostgreSQL integration tests exercise same-key replay, different-key conflict, concurrent distinct-key claims, immutable attempt fields, restricted-role donor-PII denial and request-status trigger synchronization. A new end-to-end handler integration test now drives the real HTTP order handler, `claimOrderAttempt`, provider adapter flow and PostgreSQL under `pfa_payment_runtime`; it confirms first order creation, same-key order reuse, and different-key conflict without a second provider call.
- These are disposable-database tests. They do not establish compatibility with a live Supabase pooler/session mode or Razorpay Test Mode behavior.

## Implemented order-creation transaction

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

## Implemented recovery behavior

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

## Validation coverage and remaining staging tests

- **Covered in CI:** same-key replay and database-level concurrent distinct-key claims; different-key active-attempt conflict; immutable request/amount/receipt fields; restricted role cannot read donor PII or alter financial terms; payment and webhook ledger transitions under the NOLOGIN runtime role; end-to-end HTTP order handler replay and conflict behavior using the real PostgreSQL-backed claim path, including two simultaneous same-key HTTP requests; checkout verification also requires the provider-returned payment ID to match the submitted payment ID.
- **Covered by isolated unit/integration tests:** provider receipt matching, uncertain create outcomes, duplicate webhook delivery, amount/currency mismatch, terminal-state protection and raw-body signature verification.
- **Still required in staging:** concurrent HTTP requests against the actual connection pool; real Razorpay Test Mode timeout/retry and receipt lookup behavior; failure injection after provider success; Test Mode webhook retries and duplicate delivery; Supabase session/pooler effective-role verification; operational reconciliation and alerting.

## Explicit non-goals until approved

No migration execution, database role/grant/policy changes, Razorpay credentials, staging payment, production deployment, public DNS change, PR merge, or live payment activation.


## Public donation-request idempotency addition

- `POST /api/donations/requests` now requires a UUID `Idempotency-Key` and passes it to the narrow database writer function.
- The SQL draft stores the key, request type, SHA-256 digest of the request payload and resulting request UUID. A transaction-scoped advisory lock serializes concurrent retries. Identical retries return the original UUID; reuse with different details raises a conflict.
- The browser retains the key through uncertain network outcomes and rotates it when the form changes or the request is confirmed.
- The disposable PostgreSQL integration test now races two independent sessions using the same key and asserts both receive the same request UUID.
- CI run #396 passed on commit `adf657558c37fe7519359769367f393dc450800c` (91 tests, 0 failures). A further concurrent-intake test is now being validated in CI.

## Explicit release blockers

- The public request route and policy endpoint are implemented in the isolated branch, but remain disabled unless a complete approved PFA policy is configured. No public status-reference lookup endpoint exists yet.
- Sponsor-a-Day price, flexible-donation minimum/maximum/increment, date capacity rules, donor/contact requirements, privacy notice, consent and retention must be approved by PFA.

- No PFA production migration, database login, Render deployment, Razorpay credentials, Test Mode transaction, webhook configuration, DNS/site change, PR merge or live checkout activation has occurred.


Latest validation after adding the HTTP/PostgreSQL integration test:
- Push run #52403778855 passed on commit `9872a6a298e9a074d42885097e6e65e31a4653bc`.
- URL: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52403778855


Latest checkout-identity hardening:
- Provider payment identity is now checked in addition to order ID, amount, currency and captured status during checkout verification.
- Regression test rejects a captured provider response whose payment ID differs from the submitted payment ID.
- Push CI: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52404206972 — passed.
- Pull-request CI: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52404213556 — passed.
