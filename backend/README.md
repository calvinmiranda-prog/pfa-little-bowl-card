# PFA Little Bowl — Razorpay backend preparation

This directory contains an isolated payment-backend draft on `razorpay-backend-prep`. It does not alter the existing public poster experience or SBI UPI route.

## Release status

- Not deployed; not connected to PFA's live database; public intake remains disabled unless a complete, valid, approved policy is configured.
- The current pull request is draft and unmerged.
- CI uses disposable PostgreSQL 17 and test doubles. Passing CI is not evidence of a live Supabase connection, Razorpay Test Mode transaction, Render deployment, or donor message delivery.
- No production migration, live payment, donor message, DNS change, or payment activation has occurred.
- Use a dedicated PFA staging database only after PFA approval. Never use a Sunfleurs database, Supabase `service_role`, or a broad owner account.

## Routes

- `GET /health` — process liveness only.
- `GET /ready` — readiness; returns success only when both the public API and isolated webhook PostgreSQL pools answer `SELECT 1`.
- `GET /api/donations/policy` — exposes only an active, valid policy; otherwise fails closed.
- `POST /api/donations/requests` — creates a policy-validated Sponsor-a-Day or flexible donation request using a UUID idempotency key and a 256-bit donor refund capability. The browser creates the bearer with Web Crypto, sends it only in the POST body, and displays it for the donor to retain. The backend stores only its SHA-256 hash, bound to the newly-created request inside the same database transaction; the raw bearer is never included in the SQL payload.\n- `POST /api/donations/refund-requests` — accepts only the donor capability and a UUID idempotency key. It resolves the private capability hash to exactly one verified-paid payment, records a full refund request through the lock-safe SQL transaction, and returns no ledger/provider identifiers. It rejects extra fields such as payment IDs, donation IDs, amounts or refund reasons. Requests are rate-limited by IP and capability hash. No Razorpay call is made by this public route.
- `POST /api/payments/orders` — accepts a saved request reference and reads amount/currency from PostgreSQL; it never trusts a browser-supplied amount.
- `POST /api/payments/verify` — verifies the checkout signature and fetches provider-side payment details. It does not mark the donation paid.
- `POST /api/payments/webhook` — verifies the exact raw-body HMAC, deduplicates provider event IDs and transactionally records a matching captured payment. The verified webhook is authoritative.

## Refund processing draft

The refund ledger, trusted full-refund request function, signed refund webhook reconciliation, Razorpay refund API adapter and single-attempt submission worker are now present as review-draft code. The worker claims one `requested` gateway refund through `private.pfa_claim_refund_submission()`, commits the `processing` state before network I/O, and submits the ledger-derived full amount with the stored provider idempotency key and deterministic receipt. A timeout or unmatched response moves the request to `manual_review`; the worker never automatically reclaims it or rotates the key. A valid provider response is recorded as pending submission evidence; only the signed refund webhook can confirm the full refund and change the payment ledger to refunded.

A separate read-only reconciliation worker is also drafted: it looks up a refund by its stored provider ID, or searches the payment's refund collection for the deterministic receipt after an unknown outcome. The provider adapter paginates refund collections up to a bounded maximum; if the listing remains incomplete, reconciliation fails closed rather than treating a missing result as proof of no refund. It accepts only an exact payment/amount/currency match, finalises only a provider `processed` status, and never resubmits when no match is found. Both refund worker cores now have a dedicated sequential polling process entrypoint (`npm run refund-worker`). It reconciles existing pending/uncertain outcomes before attempting one newly claimed refund, avoids overlapping cycles, uses bounded polling settings, logs only sanitised error categories, and drains an active cycle on SIGTERM/SIGINT. It is still not deployed or scheduled. The current Render Blueprint intentionally does not add a background worker service because that would introduce a separate service/plan and potential cost; staging infrastructure and a restricted worker login must be reviewed before creating it. The claim function and runtime grants are draft SQL and must be applied only after schema/role review. The submission worker is not wired into the server, scheduled, or deployed. The donor refund capability is issued and hashed during donation intake, and the public donor refund-request route is now implemented with a private capability resolver and idempotent full-refund ledger request. There is still no public refund recovery/status route. No operational reconciliation worker is deployed, and there is no live Razorpay Test Mode evidence. PFA's unconditional no-questions-asked refund policy remains the governing policy; a provider failure is a follow-up obligation, not a refusal to repay.

## Acknowledgement delivery

A database draft issues an acknowledgement number when a payment becomes verified and queues an outbox item only when the relevant receipt consent and contact channel are present. The worker core claims rows safely, rechecks the latest consent and recipient immediately before sending, uses a stable provider idempotency key, retries with backoff, and moves exhausted or expired claims to manual review. Each claim has a fresh database-generated fencing token, so a stale worker cannot finalise a newer claim.

**Delivery is not operational.** There is no configured email/WhatsApp provider adapter, provider credential, deployed worker process, schedule, production worker role, or evidence of a delivered donor message. Do not tell donors that electronic acknowledgements are being sent until the provider and worker have been configured and tested.

## Local development

1. Use Node.js 22 or newer.
2. Install the exact committed dependency tree with `npm ci --ignore-scripts --no-audit --no-fund`.
3. Run `npm test`.
4. Set the required environment variables privately before running `npm start`.

The genuine npm v3 lockfile is committed at `backend/package-lock.json`. GitHub Actions and the unapproved Render Blueprint both use the same locked-install command. CI run #537 passed the locked install and full disposable-PostgreSQL test suite. The later worker-hardening changes also passed CI run #548, including all 101 Node tests. This establishes reproducible dependency installation and validates the current draft against disposable PostgreSQL; it does not establish a live Render deployment or production readiness.

## Security and database role

The public API and webhook each use a separate PostgreSQL pool and separate restricted LOGIN credential (`DATABASE_URL` and `WEBHOOK_DATABASE_URL`). The webhook pool is passed only to `/api/payments/webhook`; readiness checks both pools. Both pools require TLS certificate verification (`rejectUnauthorized: true`). The SQL draft creates a restricted NOLOGIN runtime role; a dedicated LOGIN principal and credential must be provisioned out-of-band. Before staging, verify the actual connection's effective role, inherited memberships, grants, pooler mode and TLS behavior. Never connect the application as `postgres`, Supabase `service_role`, or another broad owner. Keep credentials out of GitHub and browser code.

## Remaining release gates

1. PFA approval of the final privacy notice, communication/receipt consent wording, retention schedule, refund policy and operating authority.
2. The genuine npm lockfile is committed, and both CI and the unapproved Render Blueprint use deterministic `npm ci` installation. Keep the lockfile and install commands in sync when dependencies change.
3. Review all SQL against the final approved PFA schema and provision the dedicated staging login/role safely.
4. Run live staging checks with fictional data: Razorpay Test Mode create/lookup, timeout and retry, signed webhook delivery/replay, reconciliation and failure injection.
5. Select and approve an acknowledgement delivery provider; implement and deploy its adapter/worker with secret management, provider-side idempotency, delivery evidence and the tested send-time consent/claim-fencing safeguards.
6. Validate the public no-reason refund-request route and SQL resolver in CI; implement safe lost-code staff recovery and donor-safe refund status; wire and schedule the refund submission/reconciliation workers; test provider pending/failed/timeout recovery before any public payment activation.
7. Review the donor-facing form and complete browser end-to-end checks against the deployed private staging backend.

## Donation policy implementation notes

The project lead's recorded policy decisions for implementation are: any donation amount, any sponsorship date, no per-day sponsorship limit, and optional phone/email contact details. The donor name remains required in the current implementation. Razorpay's technical minimum of ₹1 per online transaction is enforced; this is a provider constraint, not a PFA-imposed minimum. PFA must approve the final policy text and supporting privacy/consent/retention terms before enabling intake.

## Safety invariants

- Amounts are integer paise, validated and persisted server-side. Order creation reads the saved amount from the database.
- The donor refund bearer is exactly 32 cryptographically random bytes encoded as canonical base64url. Only its SHA-256 digest is stored in a private table; the digest is unique and bound to one donation request in the atomic intake function. The idempotency payload digest includes the capability digest, so a retry cannot substitute another bearer.
- Never accept a payment ID, order ID, donation UUID or acknowledgement number alone as donor refund authority. The donor is not asked for a refund reason or mandatory contact details.
- Browser checkout signature verification is not a substitute for the webhook ledger update.
- A timeout or uncertain provider response must not trigger an automatic replacement order; receipt lookup and reconciliation are required.
- Conflicting captured payment IDs must not overwrite the first verified payment; they are recorded for staff reconciliation.
- No electronic acknowledgement is sent without the latest explicit channel-specific receipt consent and a matching recipient.
- Existing SBI UPI and the public poster/share experience remain outside this backend draft.

## Public page integration status

The existing `sponsor-a-day.html` contains the guarded online-checkout form and Razorpay Checkout flow, but its `data-payment-api` attribute is currently empty. Consequently the online section remains hidden and no payment API request or Razorpay Checkout script is loaded from the public page. This is intentional while there is no approved staging backend endpoint. The SBI UPI link remains independently available. Before staging browser tests, configure the API origin through an approved deployment configuration and verify CORS/origin policy; do not hard-code a temporary endpoint or expose credentials in the page. The Render Blueprint now leaves `PUBLIC_SITE_ORIGIN` unset (`sync: false`), so a staging service cannot silently inherit the live PFA origin; the exact staging page origin must be entered explicitly before the backend can start. The backend also validates this setting as a canonical HTTPS origin only (no path, query, fragment or embedded credentials), and automated tests cover rejected misconfigurations. The browser-facing API origin is public configuration, not a secret; Razorpay and database credentials remain server-side.


## Razorpay Test Mode provider smoke test

A manual GitHub Actions workflow, `PFA Razorpay Test Mode smoke test`, can verify the real Razorpay Test Mode Orders API without connecting to the PFA Supabase database or writing test donor/payment rows.

Before running it, add these repository Actions secrets:
- `RAZORPAY_TEST_KEY_ID` — must be a Razorpay Test Mode key ID beginning with `rzp_test_`.
- `RAZORPAY_TEST_KEY_SECRET` — the matching Test Mode secret.

Never use live Razorpay credentials for this workflow and never paste credentials into chat or commit them to the repository. Trigger the workflow manually from the GitHub Actions tab.

The smoke test creates a ₹1 (100 paise) Test Mode order, then deliberately recovers it through the provider receipt lookup and verifies the order ID, amount, currency and test-only notes. It does not capture a payment, initiate a refund, connect to Supabase, or touch the public PFA site. The created test order remains visible in the Razorpay Test Mode dashboard.

This proves provider order creation and receipt recovery only. It does not replace browser Checkout, captured-payment, webhook, refund or production database acceptance tests.

### Refund webhook row mapping correction
The refund webhook SQL function uses an untyped PL/pgSQL `record` for the refund lookup because the SELECT intentionally projects a subset of columns. Assigning that projection to the table's `%ROWTYPE` would map fields positionally and can coerce `currency` into an unrelated numeric column. Disposable PostgreSQL CI must validate this function before staging.


## Database function-boundary audit — 29 December 2026

The production security direction is now function-mediated access, not direct table grants to the payment API. The existing allowlisted adapters cover donation intake, donor refund-request intake, checkout claim, provider-order attachment/reconciliation marking, captured-payment webhook, refund webhook, and refund-submission claim. Their exact function ownership, EXECUTE grants, output columns and reachable call graphs still require review under dedicated login roles.

A source audit found these remaining direct-table paths that must be removed before staging:

- **Checkout verification** (src/server.js): directly reads the payment transaction. Replace with a narrow function returning only provider order ID, amount, currency and state.
- **Refund submission** (src/refund-submission-worker.js): after the claim function, directly reads/locks request, payment and refund rows, updates the refund request and appends refund events. Replace the entire transaction with one atomic result-recording function.
- **Refund reconciliation** (src/refund-reconciliation-worker.js): directly reads candidates and locks/updates payment, request and refund rows. Replace with a bounded candidate-read function and an atomic reconciliation-result function.
- **Acknowledgement delivery** (src/acknowledgement-delivery.js): directly claims outbox rows, expires leases, reads donor contact and latest consent, and finalises delivery/retry/manual-review states. Replace with three narrow functions: batch claim, current recipient/consent recheck, and claim-token-fenced finalisation.
- **Refund request result** (src/database/public-payment-api.js): replace SELECT * from the capability resolver with an explicit minimal result contract.

Use separate non-superuser, non-owner, non-BYPASSRLS login roles for the public API, refund worker and acknowledgement worker. Grant each role EXECUTE only on its own allowlisted functions and no direct donor/payment/refund/consent/outbox table privileges. Function owners must be dedicated NOLOGIN roles with fixed empty search_path, fully qualified objects, strict typed inputs and minimal outputs.

Next engineering order: narrow checkout verification; complete refund submission function; complete refund reconciliation read/result functions; complete acknowledgement claim/consent/finalisation functions; then test all three exact login roles in disposable PostgreSQL with both positive workflows and direct-table denial assertions. This audit is documentation only. No live Supabase, Render, Razorpay or public-site changes were made.


### Refund submission database boundary update

The submission worker now uses only `private.pfa_claim_refund_submission()` and `private.pfa_record_refund_submission_outcome(...)`. The candidate permission draft creates a dedicated NOLOGIN refund-worker API role and a separate NOLOGIN SECURITY DEFINER function owner. The worker API receives EXECUTE on those two functions and no direct payment, donation-request or refund-ledger table privileges. The claim function now projects only the required non-PII columns. The outcome function locks the parent request, payment and refund in that order, validates the processing claim and provider response, and appends a redacted event atomically. A provider API response can move a refund to pending/manual review but cannot mark the payment refunded; signed webhook/reconciliation evidence remains authoritative.

These are disposable-CI/review drafts only. The dedicated worker LOGIN principal, role membership, schema compatibility and complete PostgreSQL tests must be reviewed before any staging use. No production SQL has been applied and the worker remains undeployed.

### Checkout verification database boundary update

The browser checkout verification route now calls the allowlisted adapter `src/database/checkout-verification-api.js` rather than selecting `public.payment_transactions` directly. Its database function returns only the stored Razorpay order ID, amount in paise, currency and payment state. It does not update payment status; the signed captured-payment webhook remains authoritative. The candidate function is in `database/PFA_RAZORPAY_CAPTURED_WEBHOOK_FUNCTION_DRAFT.sql`, owned by the restricted NOLOGIN webhook function owner and executable by the isolated test API role only. Disposable PostgreSQL assertions check the function-only call path and deny direct payment-table SELECT to that API role. Node adapter tests cover valid, missing and malformed results. CI is running; this change is not yet marked passed.
