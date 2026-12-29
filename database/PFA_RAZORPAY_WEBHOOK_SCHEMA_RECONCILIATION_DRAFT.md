# Razorpay webhook SQL implementation — schema reconciliation notes

**Status:** source-derived review notes, not executable SQL. No database was changed.

This review reads the current branch versions of:
- `PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql`
- `PFA_RAZORPAY_ORDER_IDEMPOTENCY_DRAFT.sql`
- `PFA_REFUND_LEDGER_FOUNDATION_REVIEW_DRAFT.sql`
- `PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql`
- `PFA_REFUND_SUBMISSION_CLAIM_DRAFT.sql`
- `PFA_RECONCILIATION_INCIDENTS_DRAFT.sql`
- `PFA_ACKNOWLEDGEMENT_OUTBOX_DRAFT.sql`
- `PFA_RECONCILIATION_STAFF_WORKFLOW_DRAFT.sql`
- `backend/src/webhook-processor.js` and the two webhook adapters.

The additive SQL files are review drafts, not evidence that their objects exist in either Supabase project.

## 1. Exact objects now evidenced by the source drafts

### Core payment ledger
`public.payment_transactions` fields used by the webhook functions:
`id`, `sponsor_day_request_id`, `flexible_donation_request_id`, `gateway`, `gateway_order_id`, `gateway_payment_id`, `gateway_event_id`, `amount_paise`, `currency`, `status`, `payment_method`, `verification_source`, `verified_at`.

The v4 review draft defines payment statuses:
`created`, `pending`, `verified_paid`, `failed`, `refunded`, `verification_required`.

### Order attempts
`public.payment_order_attempts` fields relevant to capture completion:
`id`, `request_type`, `request_id`, `idempotency_key_hash`, `payment_transaction_id`, `amount_paise`, `currency`, `provider_receipt`, `provider_order_id`, `state`, `last_error_code`, `created_at`, `updated_at`, `reconciled_at`.

Order-attempt states:
`creating`, `created`, `reconciliation_required`, `failed_confirmed`, `completed`.

The unique active-attempt index covers `creating`, `created`, and `reconciliation_required`. The trigger makes attempt identity/financial snapshot immutable and provider order ID immutable once attached.

### Refund ledger
`public.payment_refund_requests` fields:
`id`, `payment_transaction_id`, `request_key_hash`, `amount_paise`, `currency`, `refund_method`, `status`, `provider_refund_id`, `provider_idempotency_key`, `provider_status`, `provider_failure_code`, `requested_at`, `updated_at`, `completed_at`, `completed_by`, `completion_evidence_ref`.

Refund methods: `gateway`, `offline_manual`.
Refund statuses: `requested`, `processing`, `provider_pending`, `manual_review`, `succeeded`, `failed`.

`public.payment_refund_events` fields:
`id`, `refund_request_id`, `event_type`, `previous_status`, `new_status`, `actor_user_id`, `provider_event_id`, `evidence_reference`, `metadata_redacted`, `created_at`.

Event types: `requested`, `provider_submitted`, `provider_pending`, `provider_succeeded`, `provider_failed`, `outcome_unknown`, `manual_review`, `offline_refund_confirmed`, `reconciled`.

The refund event draft has no unique constraint on `provider_event_id`; webhook-level uniqueness on `webhook_events(provider, provider_event_id)` must be the primary event replay guard. Add a separate unique refund-event provider key only if a concrete cross-event invariant and migration path are specified.

### Reconciliation incident register
`public.payment_reconciliation_incidents` fields include provider/event ID, payment transaction ID, order ID, original and conflicting payment IDs, amount/currency, incident type, status and resolution fields. Unique keys:
- `(provider, provider_event_id)`
- `(provider, conflicting_gateway_payment_id)`

The payment runtime draft can INSERT incidents, but cannot read, update or resolve them. Staff resolution is a separate owner/admin/finance workflow.

## 2. Exact backend webhook inputs and event names

The Node handler accepts:
- Captured payment event: exactly `order.paid`, with an order entity and captured payment entity. It checks order/payment ID linkage, amount and currency equality, captured status and positive integer amount.
- Refund events: exactly `refund.created`, `refund.processed`, and `refund.failed`. It validates refund ID, payment ID, positive integer amount, INR currency, and refund status in `pending`, `processed`, `failed`.

Both functions are called only after raw-body HMAC verification. The SQL function must not be exposed to browser roles.

## 3. Correct lock order evidenced by existing workflows

The refund request and refund submission drafts establish the order:
1. Parent donation request row.
2. Payment transaction row.
3. Refund request row.

The order claim, provider order attachment and captured-payment function must use the same parent-first discipline. A candidate may be discovered without locking, but must be re-read after the parent lock and mapping must be checked again.

Do not lock a refund row and then try to acquire its parent/payment rows; that reverses the established order and risks deadlocks.

## 4. Implementation issues to resolve before executable SQL

1. **Captured-payment webhook and acknowledgement trigger ordering.** The v4 base draft requires a signature-valid webhook row in `processed` state before a payment row can be updated to `verified_paid`. The acknowledgement draft also fires after the payment becomes verified and writes acknowledgement/outbox/audit rows. The function must explicitly order event state and ledger transition to satisfy these triggers in one transaction. It must be tested with the actual trigger set, not just a mock.
2. **Order-attempt completion.** A captured-payment function must update the matching attempt to `completed` in the same transaction. It must ensure that exactly the attempt whose `payment_transaction_id` and `provider_order_id` match the ledger order is changed. An already-completed matching attempt is idempotent; another attempt must not be modified.
3. **Refund event type persistence — corrected.** The current Node adapter now passes the verified original `event.event` value as `eventType`, and the eight-argument SQL contract includes `p_event_type` immediately after `p_event_id`. SQL must validate the exact event name/status pair; it must not reconstruct the event name from status.
4. **Refund amount policy.** The refund foundation supports full refunds only. The function must require refund amount to equal the authorised refund request amount and the original payment amount. Partial refund events must not be treated as full success.
5. **Refund state transitions.** A successful refund is terminal. Stale pending/failed events must not regress `succeeded`. A provider failure must remain a follow-up obligation because PFA's confirmed policy is to refund anyone who requests one. It is not a reason to close the donor request as refused.
6. **Provider refund ID uniqueness.** The refund request has a unique partial index for non-null `provider_refund_id`. A refund ID already attached to another request is a hard reconciliation condition, not a normal retry.
7. **Reconciliation incident insertion.** A conflicting captured payment needs the exact unique incident fields. Concurrent insertion of the same provider event or conflicting payment must be handled by the unique constraints without duplicating incidents.
8. **Webhook event storage.** Only redacted metadata is permitted. Never persist full raw webhook payload, secrets, donor PII, or capability tokens.
9. **Function owner and grants.** Existing drafts mix references to `pfa_payment_runtime` and SECURITY DEFINER ownership. The final functions must be owned by a dedicated non-login, non-superuser, non-BYPASSRLS role. The API login must have EXECUTE only on the two intended webhook functions and no direct table privileges. Do not copy the permissive review policies into production.
10. **Trigger interaction and role tests.** The CI audit reports a disposable role/fixture path, not a live Supabase LOGIN role or pooler acceptance. All trigger writes, including request payment-status summary, acknowledgement, outbox and audit, must pass under the exact intended owner/runtime design.

## 5. Additional execution-model and lock-order findings (29 Dec 2026)

The full CI migration order and source files were rechecked after the first webhook failures.

### 5.1 Existing runtime role is not an execute-only webhook identity

`PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql` creates `pfa_payment_runtime` with column-scoped direct privileges on request, payment, order-attempt and webhook tables. It is deliberately used by the current order-creation and reconciliation flow and is exercised by the restricted-role CI tests.

The webhook contract's proposed backend login, by contrast, has no direct table privileges and receives EXECUTE only on two SECURITY DEFINER webhook functions. Those are incompatible grants if assigned to the same login through membership in `pfa_payment_runtime`.

Do not remove the existing runtime grants as a shortcut: the current order flow depends on them. Before implementing webhook functions, choose and test one of these distinct identities:
- retain the existing order/payment runtime identity for order creation and refund submission, and introduce a separate webhook API login with execute-only access to two narrowly owned functions; or
- redesign all payment operations behind a unified SECURITY DEFINER API, which is a larger migration and must replace—not silently coexist with—the present direct-table API.

For the separate webhook identity, define a dedicated NOLOGIN function-owner role, explicit minimum table privileges/RLS policies for that owner, fixed search_path, ownership and grants. The function owner must not be superuser or BYPASSRLS. The trigger functions invoked by the webhook transition (including acknowledgement and request-summary synchronization) must be tested under that owner model. Do not grant the webhook login membership in the existing broad runtime role.

### 5.2 Correct lock order for captured-payment completion

The earlier contract's captured-payment sequence says parent request → order attempt → payment. That is inconsistent with the already-established order/refund paths, which take parent request → payment transaction before updating/claiming an attempt or refund request. The order-attempt validation trigger also reads the payment row FOR SHARE on attempt insert/update.

Use the consistent order:
1. Discover mapping without a lock.
2. Lock the parent donation request.
3. Re-read and lock the payment transaction; verify its mapping is unchanged.
4. Lock the matching order-attempt row, if present; revalidate provider order ID and payment transaction ID.
5. Apply payment/webhook/attempt changes in that transaction.

This avoids acquiring the payment lock after an attempt lock in the captured webhook while order/refund paths acquire the payment lock first. Update the function contract before implementing SQL.

### 5.3 Trigger-aware captured-payment ordering

The v4 `pfa_check_payment_request_match` trigger validates verified-payment evidence against an already-processed, signature-valid webhook row. The payment AFTER UPDATE trigger then synchronizes the parent request summary; the acknowledgement AFTER UPDATE trigger issues the acknowledgement and audit/outbox records. The captured function must:
- insert and lock/dedupe the webhook event;
- mark it processed within the same transaction before changing payment status;
- update the payment ledger with complete gateway evidence;
- allow the AFTER triggers to complete atomically;
- complete only the matching order attempt;
- roll back all changes on any invariant/trigger failure.

The acknowledgement trigger reads donor contact/consent fields and writes acknowledgement/audit records under its own SECURITY DEFINER context. This must be included in the execute-only webhook identity test, including sequence access and trigger-owner privileges. No donor PII may be returned to the webhook API.

### 5.4 CI evidence boundary

The CI workflow currently applies the core schema, order-attempt schema, existing direct-table runtime role, order functions, incident register, acknowledgement trigger and refund drafts. It does not apply an executable webhook function file; therefore webhook integration tests fail at the missing-function boundary. The existing SQL CI pass does not validate webhook SQL or the proposed execute-only webhook role.

## 6. Next safe engineering action

The Node refund adapter already passes the original verified Razorpay event name as argument 2, and `backend/src/database/razorpay-refund-webhook-api.test.js` asserts the exact eight-argument SQL call and parameter order. No adapter change is currently required for this contract. The next implementation task is the two SECURITY DEFINER SQL functions, backed by a separate webhook function-owner/API-role draft and disposable PostgreSQL 17 privilege, trigger, rollback and concurrency tests. Keep the captured function signature at five arguments and the refund function signature at eight arguments, including the original event type. Add the SQL integration steps to CI only when the implementation and tests exist; do not mask missing-function failures with mocks.

Until those tests pass, do not apply the additive schema or function SQL to `payment-staging` or `pfa-donations`. This review is not production approval.


## 5.5 Trigger privilege map and disposable-role test boundary (29 Dec 2026)

The following is derived from the current v4 schema, order-attempt draft, runtime-role draft, and acknowledgement-outbox draft. It is a design/test checklist, not a grant script.

| Trigger/function | Execution mode in current draft | Required underlying access when invoked |
| --- | --- | --- |
| `private.pfa_check_payment_request_match()` on payment INSERT/UPDATE | Invoker rights | SELECT the linked parent request's amount/currency; SELECT the matching `webhook_events` row when verifying a gateway payment. |
| `private.pfa_sync_request_payment_status()` after payment INSERT/UPDATE | Invoker rights | SELECT payment rows for the same parent; SELECT and UPDATE the parent request's `payment_status`. |
| `private.pfa_check_order_attempt_matches_payment()` on attempt INSERT/UPDATE | Invoker rights | SELECT the linked payment transaction, including request mapping and amount/currency, with the trigger's `FOR SHARE` lock. |
| `private.pfa_guard_order_attempt_update()` on attempt UPDATE | Invoker rights | No additional table lookup in its current body; caller still needs the applicable attempt UPDATE privilege and RLS policy. |
| `private.pfa_issue_acknowledgement_after_verified_payment()` after payment status becomes verified | SECURITY DEFINER | Its own function owner needs SELECT on request contact columns and communication consents; INSERT on acknowledgements, acknowledgement outbox and admin audit; USAGE/SELECT on the private acknowledgement sequence. |
| `private.pfa_require_verified_payment_for_ack()` on acknowledgement INSERT/UPDATE | Invoker rights | SELECT the referenced payment transaction to validate verified-payment evidence. |

Important implications:

- The dedicated webhook SECURITY DEFINER owner is the effective invoker for ordinary (non-SECURITY-DEFINER) triggers reached from statements inside the webhook function. Its grants/RLS policies must satisfy the payment-match, payment-summary and order-attempt triggers; granting only payment/refund table access is insufficient.
- The acknowledgement trigger has its own SECURITY DEFINER execution context. Its access must be audited separately. Do not grant donor contact/consent access or sequence privileges to the webhook API login merely to make acknowledgement issuance work.
- The v4 payment-match trigger requires the webhook event to be marked `processed` before the payment status update. The event row and all ledger changes must nevertheless remain in the same database transaction so any later trigger failure rolls the entire operation back.
- The payment-summary trigger locks the parent request after payment update. The webhook function must already hold that parent lock first, preserving the documented parent → payment → order-attempt/refund order.
- The order-attempt match trigger takes a payment `FOR SHARE` lock. The webhook function must hold the payment row before updating the attempt, as specified in the corrected contract.

### Disposable PostgreSQL 17 tests required for this privilege map

1. Create a dedicated NOLOGIN function-owner role with no superuser, role-creation, database-creation or BYPASSRLS attributes, plus a separate NOLOGIN webhook API test role. Assert the API role is not a member of `pfa_payment_runtime`.
2. Give the function owner only the table/column privileges and explicit RLS policies required by the two webhook functions and invoker-rights triggers. Keep donor contact/consent reads out of this role if the acknowledgement trigger's separate owner can perform them.
3. Transfer ownership of only the two webhook SECURITY DEFINER functions to that owner. Grant EXECUTE only to the webhook API test role; assert PUBLIC, anon, authenticated and service_role cannot execute them.
4. Run captured-payment and refund operations under `SET ROLE` for the webhook API role. Confirm trigger chains complete while the API role itself cannot SELECT/INSERT/UPDATE/DELETE base tables or use sequences.
5. Verify acknowledgement issuance, audit insertion, consent-aware outbox creation and sequence use under the acknowledgement function's actual owner. Do not assume the owner is the same as the webhook function owner.
6. Assert the webhook function owner cannot read donor PII, cannot change request amount/currency, cannot bypass RLS, cannot own unrelated application tables, and cannot log in.
7. Exercise rollback after a forced acknowledgement/outbox/trigger error; assert the webhook event, payment ledger, request summary, order attempt/refund state and acknowledgement effects all roll back together.
8. Add concurrency tests for duplicate provider event delivery and for payment/refund operations racing with order-attempt updates. Assert no deadlocks, duplicate acknowledgements, duplicate refund events or invalid terminal-state regressions.

### CI integration gap

The current workflow applies the existing payment runtime and acknowledgement drafts, then runs JavaScript webhook tests. It does not apply a separate webhook function-owner/API-role draft or execute webhook SQL integration tests. A passing current migration bundle therefore cannot establish that the execute-only webhook architecture works. Add the new SQL and tests to the disposable PostgreSQL workflow only after the role design is implemented; never add the live PFA project as a CI target.
