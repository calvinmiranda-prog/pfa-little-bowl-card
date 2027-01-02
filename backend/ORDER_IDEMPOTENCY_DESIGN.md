# Order creation idempotency and recovery — design draft

Status: design proposal only. No database migration has been executed and no production/staging schema is assumed.

## Problem being addressed

The current route commits a `payment_transactions` row, calls Razorpay, and then writes the returned order ID. If the provider creates an order but the HTTP response is lost, or the database update fails, the application may not know the provider order ID. Marking that transaction failed and blindly retrying can create a second provider order.

A client retry can also arrive while the first request is still in flight. A database row lock around only the initial request lookup does not serialize the external provider call once the transaction is committed.

## Provider-side recovery capability verified against Razorpay documentation

Razorpay documents the `receipt` field as unique for an order. Creating another order with an already-used receipt is rejected as a duplicate request. The Orders API also supports fetching orders with a `receipt` query parameter. This gives the backend a documented recovery path after an uncertain create response:

- Generate and persist one unique receipt before the first provider call.
- Always reuse that same receipt for retries of the same logical attempt; never generate a new receipt merely because the HTTP response timed out.
- If order creation returns an ambiguous result or a duplicate-receipt response, query `GET /v1/orders?receipt=<receipt>` using server credentials.
- Accept a recovered order only if exactly one matching result is found and its receipt, amount, currency, and PFA transaction metadata all match the persisted attempt.
- If no order is found, multiple results appear, or any field mismatches, keep the attempt blocked for reconciliation/manual review. Do not blindly create a replacement.
- Verify the exact query response shape and behavior in Razorpay Test Mode before relying on it operationally.

Razorpay's documentation also says each payment attempt needs its own order; a genuinely new attempt after a confirmed failed/expired attempt therefore needs a new receipt and order, subject to PFA's retry policy.

## Required behavior

1. The browser supplies a cryptographically random idempotency key for one checkout attempt and reuses exactly that key for network retries. The key is not a payment credential.
2. The backend stores the key, request type, request ID, authoritative amount/currency snapshot, and an attempt state before making any provider call.
3. A unique constraint prevents the same key from being claimed twice. A database-level active-attempt constraint prevents two concurrent keys from creating parallel open orders for the same donation request.
4. The backend claims an attempt in a short database transaction, commits it as `creating`, and only then calls Razorpay. It does not hold a database transaction open across the network request.
5. On a successful provider response, the backend stores the Razorpay order ID and marks the attempt `created` atomically with the linked payment transaction update.
6. If the provider call times out, the process crashes, or the provider succeeds but the database write fails, the attempt becomes or remains `reconciliation_required`. The API must not automatically create a replacement order.
7. Reconciliation looks up provider orders using the unique receipt/metadata reference recorded before the provider call. It must verify the returned order's ID, amount, currency and PFA transaction metadata before attaching it.
8. If reconciliation cannot establish whether an order exists, the attempt remains blocked for manual/operational review. Do not convert uncertainty into `failed`.
9. Once a provider order is known, retries with the same idempotency key return the same stored order. A different key must not create another active order for the same donation request.
10. The webhook remains the authoritative paid-ledger event. Idempotency must not bypass webhook signature checks or the payment integrity trigger.

## Proposed persistence shape (not executable migration)

A dedicated `public.payment_order_attempts` table should contain at least:

- `id uuid primary key`
- `request_type text` constrained to `sponsor_day` or `flexible_donation`
- `request_id uuid`
- `idempotency_key text` with a unique constraint
- `payment_transaction_id uuid` referencing `payment_transactions(id)`
- `amount_paise bigint`, `currency text`
- `provider_receipt text` unique and generated before the provider call
- `provider_order_id text` nullable and unique when present
- `state text` constrained to `creating`, `created`, `reconciliation_required`, `failed_confirmed`
- `last_error_code text` (sanitised; never store secrets or raw provider payloads)
- `created_at`, `updated_at`, and optional `reconciled_at`

Required database invariants:

- Unique `idempotency_key`.
- Unique non-null `provider_order_id`.
- Unique non-null `provider_receipt`.
- At most one active attempt per `(request_type, request_id)`; active means `creating`, `created`, or `reconciliation_required`. A `created` attempt remains active until the payment is terminal and PFA's retry policy explicitly permits a new attempt.
- Immutable request identity, amount, currency, idempotency key and receipt after claim.
- State transitions enforced by a trigger or narrowly scoped database function.
- No donor-facing SELECT access. Backend-only access through a dedicated restricted role; admin access audited.

The exact foreign-key/check/index syntax must be reconciled with the approved PFA v4 schema before producing an executable migration. The current v4 file is a review draft, not an approved schema.

## API contract changes required

- `POST /api/payments/orders` must require an `Idempotency-Key` header with a strict length/character limit.
- Same key + same request returns the same attempt and, once available, the same Razorpay order.
- Same key + different request returns `409`.
- Different key while another attempt is active returns `409` with a safe status; it must not create a second order.
- `creating` or `reconciliation_required` returns a retry-later/reconciliation response, not a new order.
- Only a confirmed provider rejection that proves no order was created may transition to `failed_confirmed` and permit a later new attempt.
- Add an authenticated/operational reconciliation command or job. Never expose provider lookup or donor/payment details publicly.

## Open decisions before implementation

- Confirm the approved PFA request lifecycle and whether a failed/expired Razorpay order may be replaced.
- Confirm whether the chosen Razorpay API/account supports reliable lookup by receipt and notes, and validate its exact response/pagination behavior in Test Mode.
- Confirm the retention period for idempotency records and audit events.
- Confirm the restricted Postgres role and RLS/bypass strategy for this server-side workflow.
- Add integration tests for concurrent same-key requests, different-key collision, provider timeout after order creation, database write failure after provider success, process crash recovery, provider rejection, duplicate webhook delivery, and reconciliation mismatch.

## Explicit safety boundary

This document does not authorise a database, Razorpay, Render, DNS, website or payment change. It is a design artefact for review. No live credentials or donor data belong in this repository.
