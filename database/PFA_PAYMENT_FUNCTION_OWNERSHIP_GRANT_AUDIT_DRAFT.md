# PFA Little Bowl — payment function ownership and grant audit

**Status: source-review findings only. Not an executable migration and not approval to apply DDL.**  
Branch: `razorpay-backend-prep`

## Findings from the current SQL drafts

### 1. Order lifecycle is still invoker-rights

`PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql` defines these functions as `SECURITY INVOKER`:

- `private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)`
- `private.pfa_attach_razorpay_order(uuid,text)`
- `private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)`

The functions require the caller's restricted table and column privileges plus RLS. They explicitly grant execution to `pfa_payment_runtime`, not `pfa_payment_api`.

**Consequence:** the function-only API group cannot call these functions successfully without a deliberate redesign or a different role boundary. Do not grant the API login broad table access to hide this incompatibility.

### 2. Webhook functions use a different owner and test-only caller

The captured-payment and refund webhook functions are `SECURITY DEFINER` and are assigned to `pfa_webhook_function_owner`. Their current drafts grant execution to `pfa_webhook_api_test`.

The separate `PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql` grants the same functions to `pfa_payment_api`, but does not remove the test role's grants. The webhook owner role draft also does not itself provision or validate the production LOGIN identity.

**Consequence:** the final release package must revoke test-only grants and grant exact signatures to the chosen production webhook identity. Confirm that the function owner can execute every trigger in the call graph without receiving donor contact, consent, acknowledgement or unrelated audit access.

### 3. Checkout verification is owned by the webhook function owner

`pfa_get_razorpay_checkout_verification(uuid)` is also `SECURITY DEFINER` and owned by `pfa_webhook_function_owner`. It returns a minimal order/amount/currency/status object, which is appropriate for the browser verification route.

The current adapter calls this exact function. Keep its return contract narrow and do not let browser verification mark a payment as paid; the signed provider webhook remains authoritative.

### 4. Public donation intake and refund capability ownership are not explicitly pinned

The public donation intake draft creates `pfa_create_public_donation_request(jsonb)` as `SECURITY DEFINER` but does not transfer ownership to a dedicated NOLOGIN function-owner role in that file.

The refund transaction draft similarly creates `pfa_request_full_refund(uuid,text)` and `pfa_request_full_refund_by_capability(text,text)` as `SECURITY DEFINER` without explicit `ALTER FUNCTION ... OWNER TO ...` statements.

**Consequence:** their effective owner depends on the identity executing the migration. This is not an acceptable implicit production design. Create and review dedicated NOLOGIN owners with exact table/column grants, fixed empty search paths and audited trigger chains, then explicitly assign each SECURITY DEFINER function to its intended owner. Do not leave these functions owned by a privileged migration or service login.

### 5. Refund capability wrapper currently targets the runtime role

The refund capability wrapper is granted to `pfa_payment_runtime`, while the function-only API role draft grants it to `pfa_payment_api`. The inner payment-ID refund transaction is intentionally not granted to the public runtime role.

**Consequence:** retain the safe public capability boundary, but choose one production API group and align the wrapper grant. Verify the wrapper owner can call the inner refund function and resolve the capability without exposing the capability table or inner function to the API login.

### 6. Worker roles must remain separate

Refund submission, refund reconciliation and acknowledgement delivery are separate worker responsibilities. Do not combine their function grants into the public payment API login. Each worker needs its own restricted LOGIN principal, group membership, connection string and runtime process, with no direct table privileges.

## Recommended canonical boundary for the next design pass

The safest direction consistent with the repository's stated security goal is:

1. Public HTTP/API LOGIN: no direct table or sequence privileges; EXECUTE only on approved public-intake, order, checkout-verification, donor-refund-capability and webhook functions.
2. Dedicated NOLOGIN function-owner roles: one least-privilege owner per SECURITY DEFINER function family; explicit ownership; fixed `search_path = ''`; fully qualified object references; minimal outputs.
3. Separate webhook LOGIN if operational isolation is desired; grant only the two signed webhook RPCs and the minimal checkout-verification RPC if the runtime architecture requires it. Otherwise keep checkout verification with the public API identity and separate its owner role.
4. Separate worker LOGINs for refund submission, refund reconciliation and acknowledgement delivery; no shared privileged credentials.
5. Remove `pfa_webhook_api_test` and all stale test/runtime grants from the final release bundle.
6. Revoke default PUBLIC function execution and audit inherited role memberships and Supabase Data API exposure.
7. Run all function-owner/trigger-chain and positive/negative privilege tests in disposable PostgreSQL 17 before applying anything to Supabase staging.

This is a recommended design direction, not a claim that the current code already satisfies it. The exact owner grants and function definitions must be implemented and tested together.

## Current release boundary

No SQL was executed by this review. No Supabase schema, role, login, Render environment, Razorpay setting or public donation route was changed. Keep public donation intake disabled and preserve the existing SBI UPI route until the complete migration and end-to-end release gates pass.
