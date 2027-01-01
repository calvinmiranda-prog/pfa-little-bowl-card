# PFA Little Bowl — payment API integration gate after core CI

**Status:** implementation review; not an executable migration. No database or provider settings were changed.
**Branch:** `razorpay-backend-prep`
**Core CI:** PostgreSQL 17 run #11 and expanded privilege run #15 passed.

## Confirmed incompatibilities

### 1. Order lifecycle functions cannot be made callable by a function-only API grant alone

`PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql` defines the three order functions as `SECURITY INVOKER` and grants them to `pfa_payment_runtime`. Their bodies directly select/lock sponsor and donation requests, read and write `payment_order_attempts`, and insert/update `payment_transactions`.

`PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql` separately grants the same signatures to `pfa_payment_api`, a NOLOGIN group role intended to have no direct table privileges. That EXECUTE grant does not confer the table privileges needed by SECURITY INVOKER code. The current API role draft therefore advertises an order path that will fail at runtime unless the caller also has underlying privileges.

**Required resolution:** redesign the order functions as carefully scoped SECURITY DEFINER functions owned by a dedicated NOLOGIN order-function owner, or retain SECURITY INVOKER and provision a separate runtime identity with the exact column privileges and RLS policies required. Do not grant broad donor/payment table access to the public API login merely to make the current functions work. The owner option must include a full trigger-call-graph audit, fixed empty search path, fully qualified references, narrow outputs, explicit ownership and negative privilege tests.

### 2. Public intake/refund grants are not aligned

The public donation intake draft and refund capability wrapper grant EXECUTE to `pfa_payment_runtime`; the function-only role draft grants the corresponding functions to `pfa_payment_api`. The API draft does not revoke the old runtime grants. A final migration must choose one production caller identity, remove stale/test grants and verify the owner roles can reach only the necessary tables and nested functions.

### 3. Webhook function identity remains inconsistent

The webhook owner draft deliberately creates a NOLOGIN owner and does not grant EXECUTE to a production API identity. The webhook function drafts use that owner; a separate API-role draft grants captured-payment and refund webhook RPCs to `pfa_payment_api`. This must be consolidated into one production identity and explicit exact-signature grants. The test-only role grants must be revoked. Checkout verification should remain a narrow read-only response and must never mark a payment paid; only a signature-verified provider event can do that.

### 4. SECURITY DEFINER ownership must be explicit for every family

The public intake and refund transaction functions are SECURITY DEFINER but their drafts do not pin ownership. The final package needs distinct least-privilege NOLOGIN owners for public intake, order lifecycle, webhook processing and refund capability/transaction work, unless a documented call-graph analysis proves two families can safely share an owner. Every owner requires explicit column-level grants, required RLS policies, no LOGIN, no elevated role attributes, fixed empty search path, and tested nested trigger/function execution.

## Canonical integration order

1. Core v4 schema and its PostgreSQL 17 CI tests.
2. Order-attempt/idempotency and refund-ledger table foundations.
3. Dedicated function-owner roles and exact grants/policies.
4. Public-intake and donor refund capability functions, with explicit owner assignments.
5. Order lifecycle functions, using the selected SECURITY DEFINER or invoker design consistently.
6. Captured-payment and refund webhook functions, with the webhook owner and one production webhook caller.
7. Refund submission and reconciliation worker functions, with separate worker identities.
8. Acknowledgement outbox, owner and delivery worker.
9. End-to-end disposable PostgreSQL 17 tests, including positive and negative `SET ROLE` tests, trigger chains, duplicate/replayed webhook events, concurrent idempotency, refund transitions and rollback behavior.
10. Only after PFA policy/retention/consent approval and all staging gates: deploy the reviewed migration to the dedicated staging project, never production as a test.

## Explicitly not done

- No broad table grants were added to `pfa_payment_api` or `pfa_payment_runtime`.
- No SQL was applied to PFA staging or production.
- No Razorpay settings, Render environment variables, donor data or public donation routes were changed.
- This review is not evidence that Razorpay payment, refund or acknowledgement flows are operational.


## Dated source review — 1 January 2027

The branch now contains a candidate order-function owner migration,
`PFA_ORDER_FUNCTION_OWNER_ROLE_CANDIDATE_DRAFT.sql`. It changes the three
order mutation functions to SECURITY DEFINER and assigns them to
`pfa_order_function_owner`, with column-scoped table grants and RLS policies.
This is a candidate, not a completed role architecture.

The following issues remain after comparing the current SQL files:

1. **Checkout-verification ownership is not closed.** The API group grants
   EXECUTE on `private.pfa_get_razorpay_checkout_verification(uuid)`, but
   the order-owner candidate transfers only the three mutation functions.
   The exact definition, security mode, owner, underlying grants and
   response-column scope for the read-only verification function must be
   included in the same call-graph review. It must not become a payment
   finalisation path.

2. **Webhook caller identity is contradictory.** The function-only API role
   grants captured-payment and refund-webhook functions to
   `pfa_payment_api`, while the webhook owner draft explicitly says a
   separate webhook API login should receive those EXECUTE grants. The
   final package must choose one model. If separate logins are retained,
   the running HTTP service needs separate DB pools/credentials for normal
   API requests and webhook processing; otherwise the role draft and actual
   server connection model will disagree.

3. **Legacy grants remain part of the effective privilege surface.**
   The public-intake and refund capability wrappers have grants to
   `pfa_payment_runtime`, while the function-only role draft grants
   `pfa_payment_api`. The final migration must explicitly revoke every
   obsolete grant from PUBLIC, anon, authenticated, test-only and legacy
   runtime roles before granting the selected production caller.

4. **Owner-role closure must be proven as a complete graph, not per-file.**
   The owner candidates include order, public-intake/refund, webhook and
   acknowledgement families. Their trigger and nested-function paths,
   schema CREATE hand-off, sequence access, RLS policies and default ACLs
   must be tested together in a clean PostgreSQL 17 database. The worker
   roles remain separate and must not inherit any function-owner role.

5. **The staging runbook is not yet safe to execute.** Its 22-file order
   must be replaced with a reconciled dependency order after the above
   choices are made. Do not apply the existing runbook as written.

### Decision

Keep the existing SECURITY DEFINER owner direction for order mutation as the
working candidate, subject to the complete trigger/function call-graph audit.
Do not grant direct donor/payment table privileges to the public API login.
Do not create or change any Supabase role or apply any migration during this
review. Staging remains blocked until the caller identity, function ownership,
and complete effective-grant matrix are internally consistent and CI-tested.


## Runtime caller topology review — 1 January 2027

The current HTTP runtime has **one PostgreSQL pool** created from
`DATABASE_URL` in `backend/src/server.js`. That same pool is passed to:

- public donation intake and donor refund request writers;
- payment order creation;
- checkout-verification lookup;
- captured-payment webhook processing; and
- refund-webhook processing.

The webhook processor verifies the raw-body HMAC in Node, then calls the
captured-payment and refund-event SQL functions through that same pool.
Therefore a database design that gives webhook EXECUTE only to a distinct
webhook LOGIN cannot work with the current single-pool runtime. The earlier
draft's separate webhook API identity is not implemented by the application.

**Selected integration direction for the next code/CI stage:** keep one
restricted public payment API LOGIN as the caller for the public intake,
refund-capability wrapper, order RPCs, checkout-verification lookup, and
both signature-verified webhook RPCs. Retain separate NOLOGIN SECURITY
DEFINER owners for public intake/refund, order mutation, webhook processing
and acknowledgement trigger work. The API LOGIN must receive exact EXECUTE
grants only, no direct donor/payment/refund table or sequence privileges,
and no membership in any function-owner or worker role. The Node webhook
HMAC check remains mandatory; the SQL webhook functions are not callable
from an unauthenticated browser route.

This direction matches the existing one-pool server architecture and avoids
introducing a second set of DB credentials during the immediate staging
reconciliation. It does **not** mean the shared API LOGIN can be assumed
safe: the complete function EXECUTE allowlist, default PUBLIC grants,
recursive role membership, exposed schemas, RLS, and SECURITY DEFINER
ownership still require disposable PostgreSQL 17 positive and negative tests.

### Required code/SQL alignment

- Grant the two webhook RPC signatures to `pfa_payment_api` only after
  their ownership is assigned to `pfa_webhook_function_owner`; remove any
  test-only webhook role grants.
- Grant the read-only checkout-verification RPC to `pfa_payment_api`
  and pin it to a reviewed NOLOGIN owner (or prove a safe invoker model).
  Its return must remain limited to order ID, amount, currency and status.
- Keep the three order mutation RPCs owned by
  `pfa_order_function_owner`; ensure the owner candidate also covers every
  trigger/function invoked by those mutations.
- Keep public intake and refund capability wrappers owned by their
  dedicated owner roles; revoke legacy `pfa_payment_runtime` EXECUTE grants.
- Keep refund submission, refund reconciliation and acknowledgement delivery
  as separate worker LOGINs and pools. They are not members of the public
  payment API role.
- Revoke EXECUTE from PUBLIC, anon and authenticated on every private RPC
  before granting the selected API or worker group the exact signature.
- Provision the eventual API LOGIN out-of-band only after the SQL package
  and privilege tests are approved. Do not add a password or LOGIN creation
  to repository SQL.

### Scope boundary

This is a source-architecture decision for a staging candidate, not an
authorization to provision a login, change Render secrets, apply SQL, or
enable public intake. The Supabase access issue remains a separate external
gate. No live database or Render configuration was changed by this review.

## Superseding runtime topology correction — 1 January 2027

The earlier "Runtime caller topology review" above is superseded. A fresh
read of the current `backend/src/server.js` and database adapters on this
branch confirms that the runtime creates **two distinct PostgreSQL pools**:

- `DATABASE_URL` is used by public donation intake, donor refund requests,
  order creation and checkout-verification lookup. Its intended LOGIN is
  `pfa_payment_api_login`, a member only of `pfa_payment_api`.
- `WEBHOOK_DATABASE_URL` is used only by the Razorpay webhook route. Its
  intended LOGIN is `pfa_webhook_api_login`, a member only of
  `pfa_webhook_api`.

The webhook route passes `webhookPool` to the webhook processor; the public
payment adapters use `pool`. The API role draft intentionally excludes
webhook RPCs, and the webhook role draft grants only the two webhook RPCs.
This split is therefore aligned in the current source and SQL candidates.
The earlier one-pool recommendation must not be followed.

The current disposable PostgreSQL 17 workflow for commit
`85c45c8f9fbd62d8135ccd81807f3d2d4213bfeb` completed successfully
(run #1345, job #164487792561). Its successful steps include the public API
function allowlist/no-table-access assertion, webhook API allowlist and
cross-identity denial, captured-payment and refund webhook tests, intake and
refund owner checks, order owner checks, and the order RPC exercise.

**Remaining external staging gates:** the two restricted LOGINs have not
been provisioned or verified in Supabase; Render's service-level environment
variable listing currently contains `DATABASE_URL` but not
`WEBHOOK_DATABASE_URL`; no staging migrations have been applied; and the
staging backup/recovery prerequisite remains unverified. CI success is
disposable-database evidence only, not proof of live connectivity or payment
readiness. Keep deployment and public intake blocked until these gates are
closed.
