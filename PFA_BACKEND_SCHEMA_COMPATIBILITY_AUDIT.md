# PFA Razorpay backend ↔ v4 SQL compatibility audit

Status: static source-to-source review only. No SQL was executed, no database schema was installed, and no Razorpay or deployment operation was performed.

Reviewed:
- `backend/src/server.js` on `razorpay-backend-prep`
- `backend/ORDER_IDEMPOTENCY_DESIGN.md` on `razorpay-backend-prep`
- `PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql` (review copy; not approved/executed)

## 1. Current route/schema field compatibility

| Backend operation | SQL objects/fields | Static result |
|---|---|---|
| Load donation request | `sponsor_day_requests` or `flexible_donation_requests`: `id, amount_paise, currency` | Names/types align |
| Create payment attempt | `payment_transactions`: request FK, `gateway, amount_paise, currency, status, payment_method` | Insert fields align; exactly-one-request constraint is met by selected FK |
| Attach Razorpay order | `gateway_order_id`, `status` | Fields exist; unique partial index protects provider order mapping |
| Checkout verification | `id, gateway_order_id, amount_paise, currency, status` | Fields exist |
| Record webhook | `webhook_events`: provider/event id/type, signature flag, processing status, redacted payload, processed time | Fields align |
| Finalise payment | `gateway_payment_id, gateway_event_id, status, verification_source, verified_at` | Fields and gateway-webhook evidence constraint align with route's update |

This is a name/constraint comparison only. It does not prove the queries can run under a safe production database role.

## 2. Release-blocking privilege and trigger issue

The v4 SQL revokes all direct table privileges from `public`, `anon`, and `authenticated`. The backend currently uses a generic `DATABASE_URL` and does not establish a dedicated restricted database role or a narrow stored-procedure boundary.

The `pfa_payment_sync_request_status` AFTER trigger calls `private.pfa_sync_request_payment_status()`, which updates the linked donation request row. PostgreSQL trigger functions are not automatically SECURITY DEFINER. Under an ordinary restricted backend role, an insert/update to `payment_transactions` can therefore fail when the trigger attempts to update `sponsor_day_requests` or `flexible_donation_requests` unless the executing role has the required privilege and RLS path. Broadly granting request-table UPDATE to the payment service would be an unsafe shortcut.

Before staging, choose and test one explicit approach:
- a narrowly scoped SECURITY DEFINER trigger function with fixed empty search_path, strict ownership and explicit grants; or
- a dedicated database role with only the exact required privileges and carefully tested RLS policies; or
- a trusted, narrowly scoped database function for payment transitions and request summary synchronisation.

Do not solve this by using a browser key, exposing service_role, or giving the backend unrestricted database-owner credentials.

## 3. Order idempotency is not implemented

The current `POST /api/payments/orders` route creates a new `payment_transactions` row on every accepted call. It releases the DB transaction before calling Razorpay, so concurrent calls can both pass the request lookup and create separate attempts. A timeout/retry can also create a second attempt.

The current deterministic receipt is derived from the payment transaction UUID, which is useful for recovery of that one attempt, but it does not deduplicate a repeated HTTP request because the repeated request creates a new transaction UUID and therefore a new receipt.

The proposed `payment_order_attempts` persistence layer is not present in v4 or the live database. Its proposed active-attempt uniqueness rule, idempotency key, receipt and recovery states must be reconciled with the final schema before implementation.

## 4. Payment state handling

- Current route transitions `created → pending` after order creation; v4 allows this.
- On an uncertain create/write error, route attempts `created → verification_required`; v4 allows this.
- Webhook changes a matching `pending` or `verification_required` transaction to `verified_paid`; v4 allows both transitions and requires the matching webhook event to be processed first.
- The route does not mark payment paid from checkout verification alone; webhook remains authoritative.
- Current webhook transaction checks amount/currency/order and provider event uniqueness.

The request summary trigger is not a ledger and its multi-attempt/refund precedence remains a business-rule decision. Do not treat this summary as authoritative financial reporting.

## 5. Additional implementation blockers

1. The route hardcodes an online minimum of 10,000 paise (₹100). PFA has not confirmed that minimum in the reviewed requirements; make it an explicit approved configuration/business rule before launch.
2. No trusted staff authentication, role-scoped admin endpoints, refund workflow, donor/request submission endpoint, acknowledgement issuance workflow, or atomic audit workflow is implemented in this backend.
3. The browser Origin check is a browser-origin restriction, not user authentication or proof that a caller is trusted.
4. A dedicated server database identity, least-privilege grants, TLS/connection policy, secret storage, backup/recovery and operational reconciliation procedure remain to be designed and tested.
5. Razorpay receipt lookup behavior and response/pagination handling must be confirmed in Test Mode before recovery automation is relied upon.
6. Integration tests must cover same-key concurrency, different-key conflict, provider timeout after order creation, DB write failure after provider success, process restart, duplicate webhook delivery, trigger privileges, and all payment state transitions.

## 6. Safe next sequence

1. PFA approves the application permission policy and payment business rules.
2. Finalise a dedicated backend DB access model and test trigger execution under that exact role.
3. Reconcile the idempotency table and state machine against the final approved SQL schema.
4. Implement idempotent order creation plus a private reconciliation operation.
5. Run schema and backend integration tests using fictional data and Razorpay Test Mode.
6. Only after documented test acceptance, seek separate approval for staging deployment and later live cutover.

No schema migration, production deployment, PR merge, DNS change, or live payment activation is authorised by this audit.
