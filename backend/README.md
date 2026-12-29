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
- `GET /ready` — readiness; returns success only when runtime configuration exists and PostgreSQL answers `SELECT 1`.
- `GET /api/donations/policy` — exposes only an active, valid policy; otherwise fails closed.
- `POST /api/donations/requests` — creates a policy-validated Sponsor-a-Day or flexible donation request using a UUID idempotency key.
- `POST /api/payments/orders` — accepts a saved request reference and reads amount/currency from PostgreSQL; it never trusts a browser-supplied amount.
- `POST /api/payments/verify` — verifies the checkout signature and fetches provider-side payment details. It does not mark the donation paid.
- `POST /api/payments/webhook` — verifies the exact raw-body HMAC, deduplicates provider event IDs and transactionally records a matching captured payment. The verified webhook is authoritative.

## Acknowledgement delivery

A database draft issues an acknowledgement number when a payment becomes verified and queues an outbox item only when the relevant receipt consent and contact channel are present. The worker core claims rows safely, rechecks consent and recipient, uses a stable provider idempotency key, retries with backoff, and moves exhausted or expired claims to manual review.

**Delivery is not operational.** There is no configured email/WhatsApp provider adapter, provider credential, deployed worker process, schedule, production worker role, or evidence of a delivered donor message. Do not tell donors that electronic acknowledgements are being sent until the provider and worker have been configured and tested.

## Local development

1. Use Node.js 22 or newer.
2. Install dependencies with `npm install`.
3. Run `npm test`.
4. Set the required environment variables privately before running `npm start`.

The manifest pins direct dependency versions, but this branch currently has no `package-lock.json`. Therefore the transitive dependency tree is not locked and installs are not fully reproducible. CI and the Render Blueprint currently use `npm install`, not `npm ci`. Do not switch to `npm ci` until a genuine lockfile has been generated from the manifest and verified. A lockfile generation attempt was blocked by npm registry resolution timeout; no fabricated or partial lockfile was committed.

## Security and database role

The Node PostgreSQL pool requires TLS certificate verification (`rejectUnauthorized: true`). The SQL draft creates a restricted NOLOGIN runtime role; a dedicated LOGIN principal and credential must be provisioned out-of-band. Before staging, verify the actual connection's effective role, inherited memberships, grants, pooler mode and TLS behavior. Never connect the application as `postgres`, Supabase `service_role`, or another broad owner. Keep credentials out of GitHub and browser code.

## Remaining release gates

1. PFA approval of the final privacy notice, communication/receipt consent wording, retention schedule, refund policy and operating authority.
2. Generate and verify a genuine npm lockfile; then change CI and Render to deterministic installation.
3. Review all SQL against the final approved PFA schema and provision the dedicated staging login/role safely.
4. Run live staging checks with fictional data: Razorpay Test Mode create/lookup, timeout and retry, signed webhook delivery/replay, reconciliation and failure injection.
5. Select and approve an acknowledgement delivery provider; implement and deploy its adapter/worker with secret management, idempotency and delivery evidence.
6. Complete donor-safe receipt/status retrieval, refund processing/reconciliation and operational monitoring before any public payment activation.
7. Review the donor-facing form and complete browser end-to-end checks against the deployed private staging backend.

## Donation policy implementation notes

The project lead's recorded policy decisions for implementation are: any donation amount, any sponsorship date, no per-day sponsorship limit, and optional phone/email contact details. The donor name remains required in the current implementation. Razorpay's technical minimum of ₹1 per online transaction is enforced; this is a provider constraint, not a PFA-imposed minimum. PFA must approve the final policy text and supporting privacy/consent/retention terms before enabling intake.

## Safety invariants

- Amounts are integer paise, validated and persisted server-side. Order creation reads the saved amount from the database.
- Browser checkout signature verification is not a substitute for the webhook ledger update.
- A timeout or uncertain provider response must not trigger an automatic replacement order; receipt lookup and reconciliation are required.
- Conflicting captured payment IDs must not overwrite the first verified payment; they are recorded for staff reconciliation.
- No electronic acknowledgement is sent without the latest explicit channel-specific receipt consent and a matching recipient.
- Existing SBI UPI and the public poster/share experience remain outside this backend draft.
