# PFA Razorpay backend ↔ v4 SQL compatibility audit

Status: updated branch review. The backend order-idempotency and webhook safeguards have progressed and pass disposable PostgreSQL CI. This is not production acceptance. The v4 SQL remains a review copy; no migration, production role/grant change, Razorpay Test Mode payment, deployment, DNS change, PR merge or live activation has been performed.

Reviewed on branch `razorpay-backend-prep`:
- `backend/src/server.js`
- `backend/src/order-handler.js`
- `backend/src/order-attempts.js`
- `backend/src/provider-orders.js`
- `backend/src/razorpay-provider.js`
- `backend/src/webhook-processor.js`
- `backend/src/donation-request-validation.js`
- `PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql` (review copy only)
- additive `payment_order_attempts` SQL draft and CI-only database permission fixtures.

## 1. Route/schema field compatibility

| Backend operation | SQL objects/fields | Static result |
|---|---|---|
| Load donation request | `sponsor_day_requests` or `flexible_donation_requests`: `id, amount_paise, currency` | Names/types align |
| Claim checkout attempt | `payment_transactions` plus additive `payment_order_attempts` draft | Fields align in disposable CI schema |
| Attach Razorpay order | `gateway_order_id, status` and attempt `provider_order_id, state` | Fields align in disposable CI schema |
| Checkout verification | `id, gateway_order_id, amount_paise, currency, status` | Fields exist |
| Record webhook | `webhook_events`: provider/event id/type, signature flag, processing status, redacted payload, processed time | Fields align |
| Finalise payment | `gateway_payment_id, gateway_event_id, status, verification_source, verified_at` | Fields and gateway-webhook evidence constraint align with processor |

The disposable CI workflow successfully bootstraps PostgreSQL 17, applies the review-only v4 schema, applies the additive idempotency draft and CI-only role policies, runs privilege-boundary assertions and executes the backend test suite. This verifies the tested fixture path only; it does not prove the final production role, policies or operational deployment.

## 2. Database privilege and trigger release gate

The v4 SQL revokes direct table privileges from `public`, `anon`, and `authenticated`. The backend needs a dedicated restricted database identity and a tested permission boundary; it must not use Supabase `service_role` or `postgres` as its ordinary runtime identity.

The `pfa_payment_sync_request_status` AFTER trigger calls `private.pfa_sync_request_payment_status()`. This function is invoker-rights. The disposable PostgreSQL 17 CI flow now exercises request-status synchronization under the non-superuser, `NOBYPASSRLS` test role with the narrow `payment_status` column grant and role-scoped CI policy; the full simulated payment flow passes. This proves that specific test fixture, not the production role migration. The production role/policy candidate SQL is now applied by CI to disposable PostgreSQL 17; the privilege-boundary assertions and simulated payment flow pass under that role. This is stronger than the separate permissive fixture, but it is still not production acceptance: no LOGIN principal, inherited membership review, Supabase pooler validation or PFA approval has occurred. Do not solve any failure by broadly granting donor/request-table UPDATE.

Before any staging database migration:
- Select the production trigger/function ownership and privilege design.
- Test payment insert/update and request summary synchronization using the exact dedicated non-superuser, non-`BYPASSRLS` runtime role.
- Keep the CI-only permissive policies and grants out of production.
- Confirm exposed schemas, default privileges, TLS and connection policy.

## 3. Order idempotency — implemented in branch, not deployed

The current branch now includes:
- Mandatory URL-safe `Idempotency-Key` validation and SHA-256 digest storage.
- A short transaction locking the donation request and reading amount/currency from the database.
- Durable payment transaction and `payment_order_attempts` claim before calling Razorpay.
- Same-key replay and different-key/active-attempt conflict handling.
- A persisted unique receipt and PFA transaction/request metadata.
- Receipt-based recovery after uncertain provider outcomes; no automatic replacement order.
- Strict recovered-order matching on receipt, amount, currency and PFA metadata.
- Blocking of zero-result uncertainty, multiple results, incomplete pagination or mismatches for retry/manual reconciliation.

The additive table remains a draft applied only in disposable CI. It is not installed in the PFA Supabase project. Existing tests cover handler behavior, claim logic, provider adapter pagination, recovery and mismatch scenarios. Full real-PostgreSQL concurrent HTTP race testing and real Razorpay Test Mode receipt lookup remain outstanding.

## 4. Payment state and webhook safeguards

- Order creation moves a new ledger attempt from `created` to `pending`; uncertain provider outcomes move eligible attempts to `verification_required`.
- Checkout signature verification and provider status checks do not mark the donation paid.
- A valid signed webhook is authoritative and is checked against the provider order/payment and PFA ledger amount/currency.
- Duplicate event handling, missing/ambiguous mapping, amount mismatch and invalid signature paths have integration coverage.
- A newly added terminal-state integration test confirms that a correctly signed `order.paid` event cannot revive a `failed` payment; the event is rejected and the ledger remains failed.
- CI run for that test passed: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52393845146

The request summary status is not the authoritative financial ledger. Multi-attempt/refund precedence and reconciliation operations remain subject to PFA policy.

## 5. Remaining implementation and policy blockers

The current implementation accepts donor-entered amounts for both Sponsor-a-Day and flexible donations. It imposes no PFA-defined maximum or increment. The only amount floor in the public request validators and order-claim path is Razorpay's technical minimum of ₹1 (100 paise) per online transaction. This reflects the project lead's recorded instruction that donors may give any amount; it is not a PFA policy minimum.

1. **Donation amount:** the project lead has specified any amount, with no PFA minimum, maximum or increment. The ₹1 floor is a Razorpay online-transaction constraint. Confirm the same treatment in the final PFA-approved donor wording.
2. **Sponsor-a-Day amount:** donor-entered amount is accepted and saved server-side; the order route reads the saved amount from PostgreSQL and does not trust a browser-supplied order amount.
3. **Flexible donation bounds:** no PFA maximum or increment is imposed in the current validator; the ₹1 Razorpay technical floor applies.
4. **Sponsor date/capacity:** the project lead has specified any sponsorship date and no per-day sponsorship limit. Confirm the date-sharing behavior in the final donor-facing wording.
5. **Contact/privacy/consent:** phone and email are optional under the project lead's instruction. Final privacy notice, retention schedule and purpose/channel-specific consent wording still require PFA approval.
6. **Application administration:** trusted staff authentication, role-scoped admin endpoints, refund authorisation and complete audit/receipt operations remain incomplete.
7. **Runtime database role:** production grants, trigger privilege/RLS behavior, backup/recovery and secret storage are not implemented or accepted.
8. **Provider validation:** receipt lookup and pagination must be exercised against Razorpay Test Mode before operational reliance.
9. **Operational recovery:** an authenticated/private reconciliation job or operator procedure and alerting need to be designed and tested.

## 6. Safe next sequence

1. Obtain PFA's formal approval of the donor-facing wording, privacy notice, consent, retention and refund rules, preserving the recorded donation choices: any amount, any date, no per-day cap, and optional phone/email.
2. Finalise the restricted database identity and trigger privilege design.
3. Reconcile and approve the final SQL schema, including `payment_order_attempts`.
4. Retain the ₹1 Razorpay technical minimum; do not describe it as a PFA-imposed donation minimum.
5. Add real-PostgreSQL concurrency and failure-injection tests; then validate receipt lookup and webhook recovery in Razorpay Test Mode using fictional/test data.
6. Only after documented acceptance, request separate approval for staging deployment and later production cutover.

No schema migration, production role/grant change, live credential configuration, payment activation, deployment, DNS change or PR merge is authorised by this audit.
