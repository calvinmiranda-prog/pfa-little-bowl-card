# PFA Little Bowl — Razorpay backend preparation

This directory is an isolated backend draft on the `razorpay-backend-prep` branch. It does not change the existing static poster site or its SBI UPI route.

## Current status

- Preparation code only; not deployed and not connected to a database.
- Requires a dedicated PFA Supabase/Postgres project. Do not point it at either Sunfleurs project.
- Requires Razorpay **Test Mode** credentials for staging.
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

The database connection must use the dedicated PFA project's direct/session Postgres connection string. Keep all credentials out of GitHub and browser code. Use a dedicated restricted database role rather than a broadly privileged owner where possible; the current draft expects permission to execute the payment workflow and must be reconciled with the final database grants.

## Required work before staging

- Reconcile every SQL column, constraint and trigger against the final approved PFA migration. The current v4 SQL is a review draft and has not been parsed or executed.
- Add the PFA-approved public request creation/reference workflow and a non-enumerable public payment status reference.
- Implement the reviewed durable order-idempotency and reconciliation design in [ORDER_IDEMPOTENCY_DESIGN.md](./ORDER_IDEMPOTENCY_DESIGN.md); the current route is not yet safe for automatic retries after uncertain provider outcomes.
- Review refunds, multiple payment attempts, webhook replay/concurrency and audit writes.
- Browser payment endpoints now enforce the configured exact origin; verify browser preflight behavior against the final Little Bowl origin in staging.
- Add operational alerts and reconciliation monitoring.
- Run the full PFA staging security checklist with fictional donor records.
- Add a frontend checkout button only after the backend is deployed to a private staging URL and end-to-end tests pass.

## Important integration constraints

- Amounts are integer paise and the server reads the authoritative amount from the PFA request.
- The browser never supplies the amount or decides whether a donation is paid.
- Checkout signature verification is not a substitute for the webhook ledger update.
- The webhook handler only accepts configured event types and uses raw request bytes.
- Never put Razorpay secrets, database credentials or Supabase secret keys in frontend code.
