# PFA Little Bowl — canonical database role/function matrix (review draft)

**Status:** Reconciliation artifact for disposable PostgreSQL 17 engineering. Not executable SQL, not staging approval, and not authorisation to provision credentials or change live systems.
**Branch:** `razorpay-backend-prep`
**Decision baseline:** split public API and webhook LOGIN identities; dedicated NOLOGIN function owners; separate worker identities.

## 1. Runtime LOGIN and NOLOGIN API groups

| Runtime identity | Intended group | Allowed functions | Explicit exclusions |
|---|---|---|---|
| `pfa_payment_api_login` | `pfa_payment_api` | public donation intake; donor refund request by capability; order claim/attach/reconciliation marker; checkout verification | webhook functions; worker functions; direct table/sequence access; staff/admin functions |
| `pfa_webhook_api_login` | `pfa_webhook_api` | captured-payment webhook; refund webhook | public intake/order/refund-request functions; workers; direct table/sequence access |
| refund submission LOGIN (name to standardise) | `pfa_refund_submission_worker_api` | claim refund submission; record provider submission outcome | public API, webhook, reconciliation and acknowledgement functions |
| refund reconciliation LOGIN (name to standardise) | `pfa_refund_reconcile_worker_api` | claim, defer and record reconciliation outcome | public API, webhook, submission and acknowledgement functions |
| acknowledgement delivery LOGIN (name to standardise) | `pfa_ack_delivery_worker_api` | claim batch, get consent-checked send context, finalise delivery | public API, webhook, refund functions, staff/admin functions |
| migration operator identity | no runtime API group | reviewed DDL/migration operations only | must never be used by Render application or workers |

All LOGIN roles must be separately provisioned outside Git, non-superuser, no createdb/createrole/replication/BYPASSRLS. Verify recursive membership and effective privileges. Do not reuse `postgres`, `service_role`, an owner role, or a shared LOGIN.

## 2. SECURITY DEFINER owner/function map

| Function owner | Function family | Intended API caller | Required review |
|---|---|---|---|
| `pfa_public_intake_function_owner` | `pfa_create_public_donation_request(jsonb)` | `pfa_payment_api` | exact INSERT columns, policy/idempotency lookup, capability hashing, consent and audit trigger chain |
| `pfa_refund_capability_function_owner` | `pfa_request_full_refund_by_capability(text,text)` | `pfa_payment_api` | capability lookup, request/payment eligibility, only EXECUTE on inner refund function |
| `pfa_refund_transaction_function_owner` | `pfa_request_full_refund(uuid,text)` | capability wrapper only | exact row locks, refund/event/audit writes; must not be executable by public API LOGIN |
| `pfa_order_function_owner` | `pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)`; `pfa_attach_razorpay_order(uuid,text)`; `pfa_mark_razorpay_order_reconciliation_required(uuid,text)` | `pfa_payment_api` | candidate changes INVOKER to DEFINER; verify trigger call graph and broad cross-request non-PII visibility limitation |
| `pfa_checkout_verification_function_owner` | `pfa_get_razorpay_checkout_verification(uuid)` | `pfa_payment_api` | minimal six-column SELECT; lookup currently has no demonstrated request-bound capability; no payment finalisation |
| `pfa_webhook_function_owner` | `pfa_process_razorpay_captured_payment(text,text,text,bigint,text)`; `pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)` | `pfa_webhook_api` | non-PII payment/order/refund/webhook access; full trigger chain; never donor contact/consent access |
| `pfa_acknowledgement_function_owner` | acknowledgement issuance/guard trigger functions | trigger only | separate consent/contact/outbox/audit access |
| `pfa_ack_delivery_function_owner` | acknowledgement worker functions | `pfa_ack_delivery_worker_api` | delivery functions, consent recheck immediately before send |
| refund submission owner (exact role names per SQL draft) | refund submission worker functions | `pfa_refund_submission_worker_api` | separate claim/outcome functions |
| refund reconciliation owner (exact role names per SQL draft) | refund reconciliation worker functions | `pfa_refund_reconcile_worker_api` | separate claim/defer/outcome functions |

Every function must have a fixed empty search_path, schema-qualified references, explicit owner, explicit EXECUTE ACL, no PUBLIC/anon/authenticated/service_role execution unless specifically justified, and complete nested function/trigger privilege review.

## 3. Required source reconciliation before a migration can be called canonical

1. **Retire the legacy direct-table model from the release sequence.** `PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql` creates `pfa_payment_runtime`, grants direct column access, and uses role-wide `USING (true)` / `WITH CHECK (true)` policies. It conflicts with the selected function-only public API. Keep it as historical CI evidence only; do not include it in a staging migration.
2. **Order functions:** the older `PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql` is SECURITY INVOKER and expects `pfa_payment_runtime`; the owner candidate changes these to SECURITY DEFINER and grants the API group. Select one path. The chosen target is the owner candidate, subject to full trigger-chain tests.
3. **Webhook grants:** use `pfa_webhook_api` as the sole production group. Remove/avoid `pfa_webhook_api_test` from any staging candidate. Ensure `pfa_payment_api` has no webhook EXECUTE.
4. **Checkout owner:** use the dedicated `pfa_checkout_verification_function_owner`; remove any conflicting transfer of the checkout function to `pfa_webhook_function_owner`.
5. **Public intake/refund ownership:** ensure ownership transfers are actually present and correctly ordered. The API group may execute only the capability wrapper, not the inner payment-ID refund function.
6. **Workers:** preserve separate submission, reconciliation and acknowledgement API groups and LOGINs. Standardise exact LOGIN names and verify no membership overlap.
7. **Migration ordering:** create prerequisites, owner roles, exact object grants and RLS policies before functions/ownership transfer; temporarily grant schema CREATE only where PostgreSQL requires it, then revoke it. Install all triggers before validating owner execution.
8. **Sequences/default privileges:** explicitly inventory sequence use, default ACLs, extensions, schema privileges, function EXECUTE defaults and trigger function owners. Do not assume table grants are the complete call graph.
9. **Real LOGIN testing:** disposable PostgreSQL 17 tests must connect as each exact LOGIN, not only use superuser or SET ROLE fixtures. Assert both positive intended operations and negative unrelated-function/table access.
10. **Donor isolation:** broad owner policies are not donor-level isolation. Decide whether cross-request non-PII visibility is accepted as a documented backend-compromise risk or redesign functions to enforce request-scoped capabilities. Do not describe current broad policies as row isolation.

## 4. Runtime wiring already present in the branch

The current `backend/src/server.js` requires both `DATABASE_URL` and `WEBHOOK_DATABASE_URL`, constructs separate pools, passes the webhook pool to the webhook processor, and checks both pools in `/ready`. The Render staging service was previously inspected and did not have `WEBHOOK_DATABASE_URL` configured. Therefore the source-level split is implemented, but the deployed staging configuration is not yet proven to match it.

The public API pool currently handles donation intake, donor refund requests, order claim/attach/reconciliation and checkout verification. The webhook pool is passed to the webhook processor. The two actual LOGIN credentials and their exact effective grants remain unprovisioned/unverified.

## 5. Checkout verification authorisation decision

The current function returns only provider order ID, amount, currency and status for a supplied payment transaction UUID. This is data minimisation, not caller authorisation. UUID unpredictability alone is not an access-control mechanism.

Before staging, choose and test one:
- issue a short-lived, high-entropy checkout-verification capability bound to the payment transaction and require it in the lookup; or
- demonstrate another server-verifiable checkout session binding that prevents a caller from querying arbitrary transaction IDs.

The function must remain read-only and must never mark a payment paid. Browser signature verification/provider fetch is not a substitute for the signed webhook as the authoritative ledger transition.

## 6. Staging gate

No migration or credentials should be installed until:
- one ordered candidate migration set is generated from this matrix;
- the full set passes clean PostgreSQL 17 tests using distinct real LOGIN roles;
- role membership, function ownership, ACLs, RLS, triggers, default privileges and sequences are asserted;
- the checkout capability design is implemented and tested;
- staging backup/restore is verified;
- PFA explicitly authorises staging DDL.

No production migration, Render secret update, deployment, Razorpay activation, PR merge, or change to the live SBI UPI route is authorised by this document.
