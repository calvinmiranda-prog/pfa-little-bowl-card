# PFA Little Bowl — Razorpay backend preparation

This directory is an isolated backend draft on the `razorpay-backend-prep` branch. It does not change the existing static poster site or its SBI UPI route.

## Current status

- Preparation code only; not deployed and not connected to PFA's live database.
- Requires a dedicated PFA Supabase/Postgres project. Do not point it at either Sunfleurs project.
- Requires Razorpay **Test Mode** credentials for staging.
- The disposable PostgreSQL CI fixture passes, including the restricted-role payment-flow test and Node test suite.
- No live payment activation, real donor data, production migration or public cutover is authorised by this branch.

## Routes

- `GET /health` — service health.
- `POST /api/payments/orders` — accepts a PFA request UUID and type; reads the amount/currency from the database, creates a Razorpay order server-side and records the payment attempt.
- `POST /api/payments/verify` — checks the checkout signature against the server-stored order ID and fetches the payment from Razorpay. It deliberately does not mark the donation paid.
- `POST /api/payments/webhook` — verifies the HMAC signature against the exact raw body, deduplicates event IDs and transactionally records a matching captured `order.paid` event.

## Run locally

1. Use Node.js 22 or newer.
2. Copy `.env.example` to `.env` and fill values only in a private local environment.
3. Use a disposable PFA staging database created after PFA approval and schema review.
4. Run `npm install`, then `npm test`, then `npm start`.

The database connection must use the dedicated PFA project's direct/session Postgres connection string and a dedicated login principal (for example `pfa_payment_api_login`) that is a member of `pfa_payment_runtime`. The SQL draft creates only the restricted NOLOGIN role; the login principal and its credential must be provisioned out-of-band. Do not connect the application as `postgres`, Supabase `service_role`, or another broad owner. Keep all credentials out of GitHub and browser code. Confirm the effective database role on a staging connection before testing any endpoint.

## Required work before staging

- Reconcile every SQL column, constraint and trigger against the final approved PFA migration. CI currently applies the review SQL only to a disposable PostgreSQL fixture; it has not been applied to PFA's database.
- Complete an approved donor-safe public status/receipt reference workflow; request creation is implemented in the isolated branch but remains fail-closed pending PFA policy and migration approval.
- The current code implements durable order idempotency and donation-request idempotency, including same-key replay and a concurrent same-key PostgreSQL integration test. Complete staging tests for provider timeouts, receipt lookup and manual-reconciliation cases before enabling checkout.
- Project lead's policy instructions recorded for preparation: donor chooses any donation amount, any sponsorship date is allowed with no daily cap, and phone/email are optional. PFA privacy wording, communication consent, refund policy and retention schedule still require confirmation.
- Donor-entered amounts are validated and saved server-side. No PFA amount cap or increment is imposed. Razorpay online checkout has a technical minimum of ₹1 per transaction; the payment-order endpoint reads the saved amount from the database.
- Review refunds, multiple payment attempts, webhook replay/concurrency and audit writes.
- HTTP-level tests now cover `/health`, configuration failure, origin/preflight enforcement, order request wiring, checkout verification, provider capture matching, raw-body webhook handling and server-side provider authentication. These run against an ephemeral local HTTP server with fake dependencies.
- Browser payment endpoints now enforce the configured exact origin; verify browser preflight behavior against the final Little Bowl origin in staging.
- Add operational alerts and reconciliation monitoring.
- Run the full PFA staging security checklist with fictional donor records.
- Add a frontend checkout button only after the backend is deployed to a private staging URL and end-to-end tests pass.

## Important integration constraints

- Amounts are integer paise. The donor enters the amount in the form; the server validates it against the active policy and persists it. Payment-order creation then reads the saved amount from the database, never trusting an amount supplied to the order endpoint.
- The browser never decides whether a donation is paid.
- Checkout signature verification is not a substitute for the webhook ledger update.
- The webhook handler only accepts configured event types and uses raw request bytes.
- Never put Razorpay secrets, database credentials or Supabase secret keys in frontend code.
