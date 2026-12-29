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

Before SQL implementation, update the Node refund adapter to pass the original verified Razorpay event name if the database contract is to persist exact provider event types. Then implement the two SECURITY DEFINER functions against the field names above, with explicit trigger-aware ordering and parent → payment → attempt/refund lock ordering. The captured function signature is five arguments; the refund function signature is eight arguments, including the original event type. Run the complete disposable PostgreSQL 17 migration bundle and negative/concurrency tests.

Until those tests pass, do not apply the additive schema or function SQL to `payment-staging` or `pfa-donations`. This review is not production approval.
