# PFA Little Bowl — backend database identity wiring audit

**Status:** Updated source/configuration audit on `razorpay-backend-prep`. No database roles, migrations, secrets, Render settings, Razorpay settings or live payment paths changed by this audit.

## Executive finding

The backend source now implements **Pattern B: separate public API and webhook PostgreSQL pools**. The earlier version of this audit incorrectly described a single shared pool; that statement is obsolete.

The source-level split is present, but the deployed Render staging service was previously inspected and did not contain `WEBHOOK_DATABASE_URL`. The separate LOGIN credentials and their effective Supabase grants have not been provisioned or verified. Therefore the split is not yet operationally accepted.

## Current source wiring

In `backend/src/server.js`:

- `environmentSchema` requires both `DATABASE_URL` and `WEBHOOK_DATABASE_URL`.
- Runtime creates a public API pool and a separate webhook pool.
- Public donation intake, donor refund request, order claim/attach/reconciliation and checkout verification use the public API pool.
- `/api/payments/webhook` passes only the webhook pool to the webhook processor.
- `/ready` checks both pools and reports not-ready if either is unavailable.
- Both pools use strict TLS validation with the configured CA; do not weaken certificate verification to resolve connection issues.

The webhook processor's captured-payment and refund adapters use the injected webhook pool. Checkout verification uses the public API pool.

## Required role mapping

The current target group roles are:

- `pfa_payment_api`: public donation intake, donor refund request by capability, order claim/attach/reconciliation marker, checkout verification.
- `pfa_webhook_api`: captured-payment webhook and refund webhook only.
- Separate worker groups: refund submission, refund reconciliation and acknowledgement delivery.

The intended LOGIN principals are `pfa_payment_api_login` and `pfa_webhook_api_login`, each member only of its respective group. Worker LOGINs remain separately provisioned. No LOGIN may inherit function-owner roles, other API groups, `service_role`, `postgres`, or broad worker permissions.

## SQL reconciliation blockers

1. The legacy `pfa_payment_runtime` role draft grants direct column-level table privileges and uses broad role-wide RLS predicates. It conflicts with the function-only API design and must not be included in the staging release sequence.
2. The older order SQL uses SECURITY INVOKER and `pfa_payment_runtime`; the newer order-owner candidate uses SECURITY DEFINER and `pfa_payment_api`. Select and test only one authoritative path.
3. Webhook API grants must use `pfa_webhook_api`; CI-only `pfa_webhook_api_test` grants must not leak into staging.
4. Checkout verification must be owned by `pfa_checkout_verification_function_owner`, not also transferred to the webhook owner.
5. Public intake and refund functions need complete ownership transfer and nested trigger/function privilege validation. The public API may call the capability refund wrapper, not the inner payment-ID refund function.
6. Several function-owner RLS policies use `USING (true)` / `WITH CHECK (true)`. Narrow columns limit field access but do not create donor/request-level row isolation. Document the residual cross-request risk or redesign around request-bound capabilities.
7. Checkout verification currently returns minimal metadata but accepts a transaction UUID without a demonstrated request-bound checkout capability. UUID unpredictability is not authorisation. Resolve this before staging.
8. Verify exact LOGIN membership, function EXECUTE ACLs, schema privileges, table/column grants, sequences, default ACLs, trigger call graphs and negative access using each exact LOGIN against disposable PostgreSQL 17.

The consolidated reconciliation is recorded in `PFA_CANONICAL_ROLE_FUNCTION_MATRIX_DRAFT.md`. It is a review artifact, not executable SQL or staging approval.

## Render staging evidence previously inspected

Service: `pfa-little-bowl-payments-staging-2ul3`

- `DATABASE_URL` was present (value not accessed or exposed).
- `WEBHOOK_DATABASE_URL` was missing.
- Service deployment was older than the latest CI-validated branch commit.
- No environment variable values were read or changed.
- No deployment was triggered.

The source code's two-pool design therefore must not be represented as live staging configuration.

## Safe next sequence

1. Reconcile all SQL drafts to the canonical matrix.
2. Implement/test request-bound checkout verification capability.
3. Generate one ordered migration candidate and run it on clean disposable PostgreSQL 17.
4. Test each exact LOGIN and prove forbidden functions/tables are inaccessible.
5. Verify staging backup/restore and PFA authorisation before any staging DDL.
6. Only after staging acceptance, separately authorise Render secret provisioning and deployment.

No database migration, role provisioning, credential change, Render environment update, deployment, Razorpay configuration, PR merge, production activation or SBI UPI change was performed.
