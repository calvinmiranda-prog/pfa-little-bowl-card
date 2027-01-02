# PFA payment database function API inventory — corrected source-derived review

**Status: review and staging-preparation document only. No database migration, role, credential, Render setting, Razorpay setting, PR merge, or public payment activation is authorised by this file.**

Target staging project: `payment-staging`, project ref `abeaixbblwrmhztnhjxi`, Mumbai. Previous read-only inspection found no PFA application tables or recorded migrations. The live `pfa-donations` project was not changed.

## 1. Corrected current-code finding

The previous version of this inventory incorrectly described several current Node paths as direct-table SQL. The inspected branch `razorpay-backend-prep` now has function-backed adapters for the principal HTTP payment operations and worker operations.

This is a source review, not proof that the functions have been installed in Supabase or that the live effective grants are correct.

## 2. Current Node call paths and SQL function signatures

| Node path | Current database call | Boundary / status |
|---|---|---|
| `public-donation-writer.js` → `database/public-payment-api.js` | `private.pfa_create_public_donation_request(jsonb)` | Named function; public intake writer passes validated payload and request-bound refund-capability hash. Review function owner, return exposure, payload validation and grants. |
| `public-refund-request-writer.js` → `database/public-payment-api.js` | `private.pfa_request_full_refund_by_capability(text,text)` | Named function; passes capability hash and idempotency digest. Node now selects only `created_now`. Review inner function ownership/call graph and ensure no raw bearer or donor PII is returned. |
| `order-attempts.js` → `database/order-claim-api.js` | `private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)` | Named function; claim, replay, lock and ledger work are inside PostgreSQL. Node validates the action and minimum result shape. |
| `provider-orders.js` → `database/provider-order-api.js` | `private.pfa_attach_razorpay_order(uuid,text)`; `private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)` | Named functions; Razorpay network calls remain outside database transactions. Recovery after uncertainty is lookup-only, not blind order recreation. |
| `server.js` checkout verification → `database/checkout-verification-api.js` | `private.pfa_get_razorpay_checkout_verification(uuid)` | Named function; returns only order ID, amount, currency and status. Browser callback does not mark a payment paid. |
| `webhook-processor.js` captured payment → `database/razorpay-webhook-api.js` | `private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)` | Raw-body signature is checked in Node before function call. SQL function performs event dedupe and payment-ledger transition. |
| `webhook-processor.js` refund webhook → `database/razorpay-refund-webhook-api.js` | `private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)` | Raw-body signature is checked before function call. SQL function reconciles an already-authorised refund; it does not initiate one. |
| `refund-submission-worker.js` | `private.pfa_claim_refund_submission()`; `private.pfa_record_refund_submission_outcome(uuid,uuid,text,bigint,text,text,text,text,text)` | Function calls only. Separate refund-worker API role is drafted. Provider I/O is outside DB transaction; uncertain result is not automatically resubmitted. |
| `refund-reconciliation-worker.js` | `private.pfa_claim_refunds_for_reconciliation(integer)`; `private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)`; `private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)` | Function calls only. Separate reconciliation-worker API role is drafted. Claim token fences stale workers. Verify all function definitions, signatures and exact EXECUTE grants in the reconciled migration. |
| `acknowledgement-delivery.js` | `private.pfa_claim_acknowledgement_batch(integer,integer)`; `private.pfa_get_acknowledgement_send_context(uuid,uuid)`; `private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)` | Function calls only. Separate acknowledgement-worker API role is drafted. Send-context function rechecks paid state, latest receipt consent and contact availability. Delivery provider and worker deployment remain operational gates. |
| `server.js` readiness | `SELECT 1` | Minimal connection probe only; no table access. |

The SQL files contain review candidates for the above functions. Exact definitions and return types must be reconciled from the complete committed SQL before migration. Do not infer that a function exists merely because a Node adapter calls it.

## 3. Role separation required

The target design requires distinct login identities and function owners:

- **Payment HTTP API login:** only the minimum public intake, order, checkout-verification and signed-webhook functions. No direct table/sequence privileges; no refund submission, reconciliation, acknowledgement or staff functions.
- **Refund submission worker login:** only claim and submission-outcome functions.
- **Refund reconciliation worker login:** only claim, defer and reconciliation-outcome functions.
- **Acknowledgement delivery worker login:** only claim, consent-checked send-context and finalisation functions.
- **Function-owner roles:** NOLOGIN, non-superuser, no createdb/createrole/replication/BYPASSRLS; each owner receives only the underlying object privileges needed by its SECURITY DEFINER functions.
- **Migration owner:** separate, tightly controlled; never used as an application runtime identity.

Important: several SQL drafts create the worker API roles as **NOLOGIN group roles**. A separate LOGIN principal, membership, connection configuration and secret provisioning are still required out-of-band. Do not connect Render using `postgres`, `service_role`, or an owner credential.

The current `PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql` is not a complete deployable role package by itself: it must be reconciled with the final function owners, all worker role drafts, role membership and the actual Node function inventory. The older `PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql` uses direct table-column grants and broad `USING (true)` / `WITH CHECK (true)` policies; it is not the preferred function-only boundary and must not be copied into a production migration.

## 4. Staging acceptance gates

Before any staging DDL:

1. Reconcile the base schema and every additive SQL draft into a single ordered migration set; remove duplicate/conflicting role creation and stale grants.
2. Confirm every Node SQL call has an installed function with the exact signature and expected return shape.
3. Inspect each SECURITY DEFINER function's owner, fixed empty `search_path`, schema-qualified object references, strict argument checks and bounded outputs.
4. Revoke default/PUBLIC EXECUTE and explicitly grant only the allowlisted functions to the correct role.
5. Provision separate LOGIN identities out-of-band and verify recursive membership closure; reject membership paths to `postgres`, `service_role`, `authenticator` or other privileged roles.
6. Prove each runtime login has no direct SELECT/INSERT/UPDATE/DELETE/TRUNCATE, sequence, schema-create or unrelated function privileges.
7. Confirm the payment API cannot execute worker, staff, reconciliation or acknowledgement functions; confirm worker identities cannot execute each other's functions.
8. Verify RLS, trigger-owner privileges, default ACLs and Supabase Data API exposed schemas.
9. Confirm TLS verification and connection/pooler mode from the actual Render staging service.
10. Run fictional-data Test Mode order create/retrieve, capture/webhook replay, amount mismatch, refund submission, refund webhook, reconciliation, worker lease expiry and consent-withdrawal tests. Preserve sanitised evidence.

## 5. Known unresolved operational gates

- The staging Supabase project has not had the PFA application schema or restricted roles installed.
- Render staging has previously been observed connecting as `postgres`; this is not acceptable for payment runtime.
- Worker LOGIN identities and worker processes/schedules are not yet provisioned and verified.
- Acknowledgement delivery provider, consent wording and delivery operations are not yet approved/operational.
- A real Razorpay Test Mode order and complete end-to-end webhook/refund/reconciliation evidence have not yet been established.
- PFA policy, privacy/retention, receipt wording and operational authority must be finalised before public activation.

## 6. Release boundary

CI success on disposable PostgreSQL is useful evidence for the tested code and SQL fixtures only. It is not evidence that Supabase staging is configured, that Render uses restricted credentials, or that live payments are safe. Keep PR #1 draft/unmerged and keep public payment intake disabled until staging acceptance and PFA approval are complete. Preserve the existing SBI UPI route and Sponsor a Day public experience.

## 7. Additional source-level reconciliation findings (31 Dec 2026)

The following issues were confirmed by reading the complete committed role/function drafts. They must be resolved before producing an executable ordered migration.

1. **Payment API role-name mismatch.** `PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql` creates/grants `pfa_payment_api`, while `PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql` grants `pfa_request_full_refund_by_capability(text,text)` to `pfa_payment_runtime`. These are distinct roles. A LOGIN inheriting only `pfa_payment_api` would not receive the refund capability EXECUTE grant. The final design must choose one canonical API group role and make every function grant/revoke and login membership consistent; do not silently grant both.

2. **Refund-webhook role mismatch.** The refund-webhook function draft grants EXECUTE to `pfa_webhook_api_test`, whereas the payment API role draft grants the same function to `pfa_payment_api`. The intended runtime identity for signed webhooks must be made explicit. If webhooks share the payment API login, remove the test-only grant path from the final staging package; otherwise define and provision a separate webhook login and grant only that function set. The current inventory's broad phrase “payment HTTP API login” is not sufficient to resolve this.

3. **Reconciliation worker draft description is stale.** Its header says the worker can execute “two fixed functions”, but the file defines and grants three: claim, defer and record. The Node inventory correctly lists all three. Update the draft comment and ensure all three signatures are present in the final allowlist.

4. **Function-owner and worker grants are not yet a deployable role package.** The worker drafts create NOLOGIN API group roles but do not create their separate LOGIN principals or memberships. The payment API role draft likewise creates only a NOLOGIN group. Login provisioning and membership closure must be a separately controlled staging operation; no credentials belong in Git.

5. **Base-schema dependency and role creation order are unresolved.** The worker drafts grant privileges on tables and columns and create RLS policies before the complete base schema is proven installed. Reconciliation must establish table/column/sequence existence and exact schema ownership first, then create roles, grant owner privileges, create/alter functions, transfer ownership, revoke default execution and finally grant API execution. Avoid running the drafts as an arbitrary concatenated batch.

6. **SECURITY DEFINER owner review remains incomplete.** The owner drafts use explicit column grants and RLS policies, but the effective function call graph, trigger execution, sequence/default privileges, and all referenced objects have not yet been proven together against the final schema. The `USING (true)` policies are scoped to dedicated NOLOGIN function-owner roles, not worker API logins; nevertheless they require an explicit least-privilege review and must not be copied to runtime roles.

7. **Refund reconciliation migration adds durable claim columns.** `PFA_REFUND_RECONCILIATION_WORKER_FUNCTIONS_DRAFT.sql` adds `reconciliation_claimed_at` and `reconciliation_claim_token` to `payment_refund_requests`. This is a schema change, not merely a role/function grant. Confirm compatibility with the base table definition, indexes, retention and worker retry semantics before staging.

8. **Acknowledgement delivery is a separate release dependency.** The delivery worker role is distinct from `pfa_acknowledgement_function_owner`, which owns the acknowledgement issuance/guard trigger. The final migration must preserve that separation and validate both function-owner paths. The worker's three functions are not permission to send messages unless the external delivery provider, consent checks and worker runtime are configured and tested.

9. **Do not treat the refund capability wrapper as standalone.** It calls `pfa_request_full_refund(uuid,text)` as a SECURITY DEFINER function. The inner function's owner, required table/sequence privileges, fixed search path, and execution grant path must be verified as part of the call graph. The donor-facing role should receive only the capability wrapper, not the inner payment-ID function.

These are static source findings. No staging SQL was executed, no Supabase objects or roles were changed, and no payment or refund was initiated.
