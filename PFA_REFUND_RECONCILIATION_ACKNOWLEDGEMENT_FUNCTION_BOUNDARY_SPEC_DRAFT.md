# PFA refund reconciliation and acknowledgement delivery function boundary

**Status: implementation specification only. Not executable SQL. Not applied to Supabase. Not a production approval.**

This specification closes the two direct-table worker gaps identified in the current source on 30 December 2026. It is intentionally separate from the existing refund-submission worker API and acknowledgement-issuance trigger owner.

## 1. Refund reconciliation worker

### Worker API role
Create a dedicated NOLOGIN group role for CI and a separate LOGIN identity for the deployed reconciliation worker. The login must have:
- USAGE on the private API schema only;
- EXECUTE on the two functions below only;
- no direct table, sequence, schema CREATE, staff, webhook, or acknowledgement privileges;
- no membership in postgres, service_role, authenticator, or any owner role.

Do not reuse pfa_refund_worker_api: that role is scoped to refund submission, not provider reconciliation.

### Claim function
`private.pfa_claim_refunds_for_reconciliation(batch_size integer)`

- Validate batch_size is 1–100.
- In one transaction select eligible Razorpay refund rows in provider_pending/manual_review using FOR UPDATE SKIP LOCKED.
- Assign a fresh UUID attempt token and claimed_at lease to each selected refund. Add nullable reconciliation_claim_token and reconciliation_claimed_at columns if the final schema does not already provide equivalent fields.
- Return only refund UUID, payment UUID, provider payment ID, provider refund ID if known, ledger-derived amount/currency, stable provider receipt, and attempt token. No donor/contact/request fields.
- Do not claim a row already leased by a live worker. Expired claims may be reclaimed only with a new token.

### Record function
`private.pfa_record_refund_reconciliation(refund_id uuid, attempt_token uuid, result_kind text, provider_status text, provider_refund_id text, safe_failure_code text)`

- Accept only a closed result enum: exact_match, no_match_complete, provider_list_incomplete, mismatch, provider_error.
- Lock in the established order: parent donation request, payment transaction, refund request.
- Require the exact current attempt token and a valid unexpired claim. A stale token must return claim_lost without changing any ledger row.
- For exact_match, independently validate stored Razorpay payment ID, refund ID, full amount, INR currency, and provider status. Only processed + exact full match may set refund succeeded and payment refunded in the same transaction.
- Pending stays provider_pending. Failed, incomplete, mismatch, timeout and unknown states stay manual_review or provider_pending according to the existing state model; none may mark the payment refunded.
- Append a redacted refund event and audit evidence atomically. Do not store provider payloads, donor PII or secrets.
- Clear claim token/lease on terminal record. A no-match result must never cause a new provider refund submission.

### Node worker change
Replace all SQL in backend/src/refund-reconciliation-worker.js with calls to a typed adapter for the two functions. The worker may call Razorpay outside database transactions, then record the result with the exact claim token. It must not dynamically construct SQL or table names.

## 2. Acknowledgement delivery worker

Create a separate dedicated NOLOGIN function owner and worker LOGIN/API role. Do not reuse pfa_acknowledgement_function_owner: that role belongs to the verified-payment issuance trigger and can read donor contact fields and consent records.

### Claim function
`private.pfa_claim_acknowledgement_batch(batch_size integer, max_attempts integer)`

- Validate batch_size 1–100 and max_attempts 1–20.
- Reclaim expired sending leases, moving exhausted items to manual_review.
- Claim only due queued/failed rows with verified-paid parent payment and currently valid receipt consent plus a usable channel-specific contact.
- Use FOR UPDATE SKIP LOCKED, assign fresh claim tokens and increment attempt counts atomically.
- Return only outbox ID, acknowledgement ID/number, channel, attempt count and claim token. Do not return contact information from this function.

### Send-context function
`private.pfa_get_acknowledgement_send_context(outbox_id uuid, claim_token uuid)`

- Require exact current token and sending status.
- Re-read current verified-paid state, latest purpose=receipt/channel-specific consent and current donor recipient immediately before send.
- Return exactly one current recipient and acknowledgement number only when all checks pass. Return no recipient when consent is absent/revoked, the payment is no longer verified-paid, or contact is unavailable.
- Function owner gets only column-level SELECT on donor email/phone and the required consent/payment/acknowledgement/outbox columns. It gets no general donor export or update/delete privileges.
- Worker API login gets EXECUTE only; no direct table access.

### Finalise function
`private.pfa_finalize_acknowledgement_delivery(outbox_id uuid, claim_token uuid, result_kind text, safe_error_code text, retry_at timestamptz)`

- Closed result enum: sent, retry, manual_review, suppressed.
- Require exact token and sending status; stale token must be claim_lost.
- Atomically update outbox and acknowledgement delivery status; clear token and lease.
- Enforce bounded retry and safe error-code validation inside the database function, not only in Node.
- Do not accept recipient, acknowledgement number, payment ID, donor ID or arbitrary status from the caller.

### Node worker change
Replace claim transaction, CURRENT_RECIPIENT_SQL and finalisation SQL in backend/src/acknowledgement-delivery.js with the three typed function calls. Keep provider delivery outside database transactions. Preserve stable provider idempotency key and ensure a provider success followed by DB timeout is recovered using the same key. If send-context returns no eligible recipient, suppress delivery and finalise as suppressed/manual_review without calling the provider.

## 3. CI requirements before these drafts can be considered implemented

Add both SQL drafts to pull_request and push path filters and execute them in dependency order in disposable PostgreSQL 17. Add integration tests that use the exact worker LOGIN roles.

Refund reconciliation negative tests:
- worker cannot SELECT/INSERT/UPDATE/DELETE any table or access sequences;
- payment runtime and refund submission API cannot execute reconciliation functions;
- stale/expired token cannot update ledger;
- exact provider mismatch, incomplete listing, missing result, duplicate and out-of-order result cannot finalise payment;
- exact processed full refund changes refund and payment state atomically and appends exactly one redacted event;
- no-match never triggers another provider refund submission;
- two concurrent workers cannot own the same live claim.

Acknowledgement delivery negative tests:
- worker cannot read donor tables, consent, payment or acknowledgement tables directly;
- trigger owner cannot execute worker delivery functions unless explicitly needed (it is not);
- payment runtime and refund worker cannot execute delivery functions;
- latest consent withdrawal between claim and send prevents provider invocation;
- current recipient change is reflected in send context;
- wrong/stale claim token cannot finalise a later worker's claim;
- sent/retry/manual/suppressed outcome changes outbox and acknowledgement consistently and atomically;
- provider errors do not leak recipient or provider response content into result/logs.

The Node worker tests must assert that these modules issue only the approved function calls and no direct table SQL remains.

## 4. Release boundaries

This specification does not implement the functions or refactor the workers. It does not alter any live Supabase project, Render service, Razorpay configuration, public page, UPI flow or PR merge state. A passing CI run against disposable PostgreSQL is required before this work can be considered implemented. Live staging migration requires a separate review and approval gate.
