# PFA payment database function API inventory — source-derived review draft

**Status: design and implementation planning only. This file does not connect the backend to Supabase, apply SQL, create roles, deploy services, configure credentials, merge the PR, or enable public payments.**

Target staging project: `payment-staging` (PFA organisation, Mumbai, project ref `abeaixbblwrmhztnhjxi`). The project was inspected read-only on 29 December 2026: status ACTIVE_HEALTHY, PostgreSQL 17.12, no application tables in public/private, and no recorded migrations. The live `pfa-donations` project was not accessed or changed in this work.

## 1. Required architecture decision

The existing Express backend and worker modules issue direct SQL against `public` tables as well as calling two existing `private` functions. That is incompatible with the proposed least-privilege function-only payment login. The application must be refactored behind typed database adapters before any payment runtime credentials are issued.

Target roles:
- `pfa_payment_api`: dedicated LOGIN role for the HTTP service; no direct table/sequence privileges and EXECUTE only on the minimum public API functions.
- `pfa_payment_worker`: separate LOGIN role for trusted background jobs; no direct table/sequence privileges and EXECUTE only on worker functions.
- `pfa_payment_fn_owner`: dedicated NOLOGIN function owner, not superuser and not BYPASSRLS, with narrowly scoped underlying privileges.
- Do not use `postgres`, `service_role`, `anon`, `authenticated`, or a general owner credential as the application login.

Every privileged function must have a fixed empty search_path, schema-qualified objects, typed arguments, strict validation, explicit owner and EXECUTE grants, PUBLIC/anon/authenticated/service_role revocations, bounded outputs, transaction-safe locking and documented idempotency. Do not introduce generic SQL, table-name, column-name or arbitrary JSON patch functions.

## 2. Source-derived statement-to-function map

| Existing module / operation | Current database access | Required function boundary |
|---|---|---|
| `public-donation-writer.js` | Calls `private.pfa_create_public_donation_request(jsonb)` | Retain only after signature, owner, grants, payload validation and output are reviewed. Prefer typed arguments or a narrowly validated versioned composite. Return request UUID and one-time raw refund capability only to the caller; persist only its hash. |
| `public-refund-request-writer.js` | Calls `private.pfa_request_full_refund_by_capability(text,text)` | Retain only after review. Inputs must be capability hash and idempotency digest; resolve exactly one eligible paid payment internally; return only generic accepted/unavailable result. |
| `order-attempts.js` | Direct transaction: locks donation request; reads attempts; inserts payment transaction and order attempt | `private.pfa_claim_checkout_attempt(request_type, request_id, idempotency_key_hash)`. Derive amount/currency from stored request; enforce INR/provider floor; atomically claim or replay; return minimum checkout fields. Remove browser-controlled minimum from trust boundary. |
| `provider-orders.js` | Provider order create/recovery plus SQL persistence | Separate `private.pfa_attach_provider_order(attempt_id, provider_order_id, provider_receipt, amount, currency)` and `private.pfa_record_order_uncertain(attempt_id, safe_error_class)`. External Razorpay calls remain outside DB transactions. |
| `server.js` checkout verification | Direct SELECT of payment transaction by UUID and gateway | `private.pfa_get_checkout_verification_context(opaque_request_ref, provider_order_id)`; return only transaction ID, stored order ID, amount, currency and current state. Signature and provider fetch remain in service; callback never marks paid. |
| `webhook-processor.js` payment webhook | Direct transaction writes event dedupe, matches order/payment, locks request and payment, records incidents, updates ledger | `private.pfa_process_verified_payment_webhook(event_id, event_type, provider_order_id, provider_payment_id, amount_paise, currency, redacted_payload)`. Call only after raw-body HMAC validation. Function must atomically dedupe, match, lock and apply allowed transitions; return a small outcome enum. |
| `webhook-processor.js` refund webhook | Direct transaction writes event, matches payment/refund, locks request/payment/refund, records refund events and updates payment status | `private.pfa_process_verified_refund_webhook(event_id, provider_payment_id, provider_refund_id, provider_status, amount_paise, currency, safe_failure_code, redacted_payload)`. HMAC validation stays in service; exact full-amount match and state transition happen atomically. |
| `refund-submission-worker.js` | Claims refund row and writes submission evidence/status | `private.pfa_claim_refund_submission()` plus `private.pfa_record_refund_submission_result(refund_id, attempt_token, provider_result_enum, provider_refund_id, safe_error_code)`. Worker role only. Claim token fences stale workers; network call outside transaction; uncertain response goes to manual review, never automatic resubmit. |
| `refund-reconciliation-worker.js` | Reads pending refund/payment data and records provider reconciliation evidence | `private.pfa_list_refunds_for_reconciliation(batch_size)` and `private.pfa_record_refund_reconciliation(refund_id, attempt_token, exact_match_result, provider_status, provider_refund_id, safe_evidence_ref)`. Return only provider identifiers/amounts needed for a single refund; no donor PII. |
| `acknowledgement-delivery.js` | Claims outbox rows, joins donor contact, reads latest consent, updates outbox and acknowledgement rows | `private.pfa_claim_acknowledgement_batch(batch_size)`, `private.pfa_get_acknowledgement_send_context(outbox_id, claim_token)`, and `private.pfa_finalize_acknowledgement_delivery(outbox_id, claim_token, result_enum, safe_error_code, retry_at)`. The send-context function rechecks paid state, latest purpose/channel consent and recipient immediately before send. Claim token fences stale workers. Only worker role receives EXECUTE. |
| Staff/reconciliation operations | Draft staff workflow and incident SQL are separate from public route | Keep separate staff-only API functions and separate staff identity/authorisation. Never grant staff/incident/export functions to payment API login. |

The named signatures are design placeholders, not executable SQL. Final argument types and return types must be taken from the complete schema and SQL semantics after the schema draft is reconciled.

## 3. Required adapter refactor

Create a typed database adapter layer (for example `backend/src/database/payment-api.js` and `backend/src/database/payment-worker.js`) that calls only the approved function names with positional typed parameters. HTTP handlers and worker cores must depend on these adapters, not on `pool.query` table SQL. Do not allow arbitrary function names or raw SQL to be passed into the adapter.

Keep provider I/O separate:
1. Database function claims durable work and commits.
2. Node service calls Razorpay outside the transaction.
3. A second function records the provider result using the claim token and idempotency reference.
4. Signed webhook remains authoritative for captured payment and completed refund state.

## 4. Staging project checks still required before first migration

Read-only inspection confirmed the project is healthy, in Mumbai, and has no application tables or migrations. Supabase-managed schemas (auth, storage, realtime, extensions and related schemas) exist; their presence is normal and must not be mistaken for PFA application schema.

Before any migration:
- Confirm exact database connection mode and TLS certificate behaviour for the selected connection string.
- Inspect exposed Data API schemas and default privileges; keep payment tables/functions outside browser-exposed schemas where possible.
- Create separate API and worker logins with no inherited owner/service-role privileges; verify recursive role membership.
- Confirm project backup/PITR and restore options.
- Reconcile the proposed base schema and all additive drafts into one ordered migration set.
- Run the full schema and role tests in disposable PostgreSQL 17 using the exact proposed login roles.
- Only then prepare a staging-only migration for review. No migration is authorised by this inventory.

## 5. Mandatory negative tests

Using the actual proposed login roles, prove:
- Direct SELECT/INSERT/UPDATE/DELETE on all PFA payment, donor, refund, webhook, consent, outbox, staff, idempotency and audit tables is denied.
- Direct sequence access and schema creation/alteration are denied.
- Payment API login cannot execute worker, staff, reconciliation or acknowledgement functions.
- Worker login cannot read donor PII except a single consent-checked recipient returned by the send-context function.
- No function leaks donor PII, raw refund bearer, capability hash, full webhook body or staff/audit history.
- No caller can change request identity, amount, currency or refund amount.
- Payment state cannot become paid without a valid signed, matching webhook.
- Refund state cannot become succeeded without exact provider confirmation.
- Replays, concurrency, lock order, timeout/recovery, stale worker fencing and consent withdrawal are covered.

## 6. Release boundaries

This inventory is committed to the existing development branch only. It does not change the staging or live database, Render, Razorpay, DNS, public page, UPI route or PR merge state. Do not connect a backend to the staging database until the function API and schema are implemented, reviewed and migrated into staging with fictional data. Do not connect any Test Mode runtime to the live `pfa-donations` project.
