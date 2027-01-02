# Razorpay webhook database function contract — review draft

**Status:** design contract only. Not executable SQL. Do not apply to staging or production.

This contract defines the database behaviour required by the Node adapters:
- `private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)`
- `private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)`

The functions must be implemented only after reconciling the exact table definitions, constraints, triggers, and status enums in the complete approved PFA migration set. The original base migration currently visible in this branch is not sufficient on its own to establish the additive payment/refund table definitions. Do not infer those definitions.

## Shared security requirements

1. Both functions are owned by a dedicated `NOLOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS` function-owner role. Never use `postgres`, `service_role`, or the application login as the SECURITY DEFINER owner.
2. Set `SECURITY DEFINER` and `SET search_path = ''`. Fully qualify every object name, including built-ins where ambiguity could arise.
3. Revoke EXECUTE from `PUBLIC`, `anon`, `authenticated`, and `service_role`. Grant only to the dedicated backend API login that needs the operation.
4. The backend login receives no direct SELECT/INSERT/UPDATE/DELETE/TRUNCATE on donor, payment, webhook, refund, reconciliation, or order-attempt tables; no sequence privileges.
5. Validate all arguments in SQL as well as Node. Never trust caller-supplied event type, signature validity, payment status, amount source, or request ownership.
6. Return only a compact JSON object with a documented `action`. Never return donor PII, capability hashes, raw webhook payloads, staff identifiers, or internal error text.
7. All work, including webhook event insertion, event state, ledger changes, refund events, and incident records, must commit or roll back atomically.
8. Do not swallow unexpected SQL exceptions. The function must raise on invariant violations so the webhook endpoint returns a retryable server error.
9. The raw webhook signature is verified by Node before calling either function. The functions may record `signature_valid=true` only because execution is granted exclusively to the trusted backend role. Do not expose these functions to browser roles.

## Captured payment function

Signature:

```sql
private.pfa_process_razorpay_captured_payment(
  p_event_id text,
  p_order_id text,
  p_payment_id text,
  p_amount_paise bigint,
  p_currency text
) returns jsonb
```

### Input invariants
- Event ID is nonblank and at most 128 characters.
- Order ID matches the Razorpay `order_[A-Za-z0-9]+` form.
- Payment ID matches `pay_[A-Za-z0-9]+`.
- Amount is a positive integer in paise.
- Currency is exactly `INR`.
- Node has already validated the raw signed payload and that payment is captured, and has checked order/payment payload consistency. SQL must still validate the arguments above.

### Transaction and lock order

1. Insert a redacted `webhook_events` row with provider `razorpay`, event ID, event type `order.paid`, signature_valid true, and only order ID, payment ID, amount and currency in the redacted payload.
2. If the provider/event unique key already exists, return `{"action":"duplicate"}` without reapplying business effects. A concurrent insert must wait for the unique-key conflict to resolve.
3. Find the unique Razorpay payment transaction by gateway order ID. If none exists, roll back the entire transaction and return `order_not_linked`; the provider must retry. If multiple matches exist, roll back and return `ambiguous_order`.
4. Derive exactly one parent request identity from the payment row. If neither or both request FKs are populated, return `invalid_mapping` after rolling back.
5. Lock the parent donation request first (`sponsor_day_requests` or `flexible_donation_requests`), then re-read and lock `payment_transactions`, then lock the matching `payment_order_attempts` row. Revalidate all mapping and provider-order identifiers after each lock. This parent → payment → attempt order matches the existing order/refund workflows and avoids taking the attempt lock before the payment lock.
6. Re-read and lock the payment transaction. Confirm it still maps to the same Razorpay order, and compare stored amount and currency with the webhook. If mismatch, record the webhook as rejected and return `amount_mismatch`.
7. If already `verified_paid`:
   - Same payment ID: mark event processed; ensure the matching order attempt is completed; return `already_verified`.
   - Different payment ID: preserve the original ledger payment ID; mark the new event rejected; append one idempotent reconciliation incident containing the original and conflicting IDs and the amount/currency; return `conflicting_payment`.
8. Otherwise only statuses explicitly permitted by the reviewed transition graph may move to `verified_paid`. Do not convert failed/refunded/otherwise terminal states. If disallowed, mark event rejected and return `state_rejected`.
9. Before updating the payment row, ensure the webhook event is marked processed in the same transaction if the base migration trigger requires an already-processed, signature-valid event. Update the ledger with provider payment ID, event ID, source `gateway_webhook`, verified timestamp, and status `verified_paid`.
10. Mark the matching order attempt completed if its state permits. Do not alter a different order attempt.
11. Return `{"action":"processed"}`.

### Allowed action values

`processed`, `duplicate`, `already_verified`, `conflicting_payment`, `amount_mismatch`, `state_rejected`, `order_not_linked`, `ambiguous_order`, `invalid_mapping`, `request_missing`.

The Node adapter maps these actions to HTTP responses. No function should return arbitrary free-form messages.

## Refund webhook function

Signature:

```sql
private.pfa_process_razorpay_refund_event(
  p_event_id text,
  p_event_type text,
  p_refund_id text,
  p_payment_id text,
  p_amount_paise bigint,
  p_currency text,
  p_provider_status text,
  p_failure_code text
) returns jsonb
```

### Input invariants
- Event ID nonblank and at most 128 characters.
- Refund ID matches `rfnd_[A-Za-z0-9]+`.
- Payment ID matches `pay_[A-Za-z0-9]+`.
- Amount is positive integer paise; currency exactly `INR`.
- Event type is exactly `refund.created`, `refund.processed`, or `refund.failed`.\n- Event type/status pair must be one of (`refund.created`,`pending`), (`refund.processed`,`processed`), or (`refund.failed`,`failed`).\n- Provider status is one of `pending`, `processed`, `failed`.
- Failure code/reason is optional, bounded, and redacted before persistence. Never store arbitrary full provider payloads.

### Transaction and lock order

1. Insert redacted `webhook_events` with provider `razorpay`, provider event ID, exact refund event type, signature_valid true, and only refund/payment IDs, amount, currency and status.
2. Duplicate event returns `duplicate` without replaying side effects.
3. Find the unique payment transaction by Razorpay payment ID. Missing/ambiguous mapping is a manual reconciliation outcome; never invent a payment association.
4. Derive exactly one parent request and lock it first.
5. Lock the payment transaction second; confirm the stored gateway payment ID, amount and currency exactly match the refund event. Reject mismatch.
6. Only payment states `verified_paid` or `refunded` can be reconciled.
7. Lock the authorised refund request third. Require exactly one matching request, method `gateway`, exact full amount/currency, and either no provider refund ID or the same refund ID. A provider event must never create or authorise a refund request by itself.
8. If refund already succeeded, mark event processed and return `already_succeeded`. Never regress succeeded to pending/failed.
9. Map provider status:
   - `processed` -> refund request `succeeded`; payment ledger -> `refunded`.
   - `pending` -> `provider_pending`, unless existing state is `manual_review`, which must remain manual review.
   - `failed` -> `manual_review`; this is not a donor-policy denial. PFA still owes the refund and staff follow-up is required.
10. Store provider refund ID/status and bounded failure code. Append exactly one `payment_refund_events` record for this provider event with redacted metadata. Ensure idempotency is protected by provider event uniqueness and any refund-event unique constraint.
11. Mark webhook event processed only after all corresponding ledger/refund changes have succeeded.
12. Return the compact action corresponding to the resulting state.

### Allowed action values

`processed`, `provider_pending`, `provider_failed`, `already_succeeded`, `duplicate`, `mapping_not_found`, `amount_mismatch`, `payment_state_rejected`, `refund_not_authorised`, `retry_mapping`, `request_missing`.



### Runtime identity separation (required before implementation)

The current `pfa_payment_runtime` role is not an execute-only webhook identity: its reviewed draft grants column-scoped direct table privileges used by order creation, order reconciliation and refund submission. Do not grant this role to the webhook API login while claiming that login has execute-only access.

For the webhook endpoints, provision a separate backend login with no membership in `pfa_payment_runtime`, and grant it EXECUTE only on these two functions. Own the functions with a dedicated NOLOGIN/NOSUPERUSER/NOBYPASSRLS role and grant that owner only the required table/sequence privileges and RLS policies. Test the existing payment-summary and acknowledgement triggers under this owner model, including their SECURITY DEFINER owners and sequence access. If a unified function-only backend is preferred, redesign and replace all existing order/refund runtime operations as a separate migration; do not mix the two models implicitly.

## Required negative and concurrency tests before SQL is accepted

- Duplicate same event delivered concurrently; exactly one set of effects.
- Two different event IDs for the same captured payment; no duplicate ledger transitions.
- Two different captured payment IDs for one already-verified order; original payment remains authoritative and one incident is recorded for each distinct conflicting payment.
- Event arrives before order attachment; transaction rolls back and provider retry can succeed after attachment.
- Wrong order, payment, amount, currency, or request mapping; no verified payment.
- Unknown or terminal payment state; no forced transition.
- Refund event without an authorised full refund request; no refund row created.
- Refund ID conflict, amount mismatch, currency mismatch and wrong payment ID.
- Refund pending then processed; state progresses once.
- Refund processed then stale pending/failed event; succeeded remains terminal.
- Refund failed; remains manual review and donor refund obligation remains open.
- Lock-order/deadlock tests with order creation/attachment, payment verification and refund operations running concurrently.
- API login cannot SELECT/INSERT/UPDATE base tables, invoke unrelated functions, or execute either function as anon/authenticated.
- Function owner cannot login, bypass RLS, create roles/databases, or own unrelated application tables.

## Stop conditions

Do not write or apply executable SQL until:
- The exact additive DDL for `payment_order_attempts`, `payment_refund_requests`, `payment_refund_events`, and `payment_reconciliation_incidents` has been retrieved and reconciled.
- The exact refund status/event enums and unique constraints have been checked.
- Trigger order and lock order have been verified against the complete migration set.
- A disposable PostgreSQL 17 test database is available for migration and concurrency tests.

This contract does not create tables, roles, grants, functions, or data. It is not a migration and does not authorise production activation.
