# PFA Little Bowl — ordered payment migration reconciliation plan

**Status: planning artifact only. Not executable SQL and not approval to apply DDL.**  
Branch: `razorpay-backend-prep`  
Target under consideration: dedicated PFA staging project only. The live PFA donation experience and SBI UPI route must remain untouched.

## Purpose

The repository currently contains a core schema draft and multiple additive SQL drafts written at different times. They are not safe to concatenate. This plan records the dependency order and the blocking design decisions required before a single migration can be generated and tested.

## Proposed migration phases

### Phase 0 — freeze inputs and establish baseline

1. Pin the exact commit for every source draft used.
2. Confirm the target staging project is the dedicated PFA project and take/verify a restorable backup.
3. Confirm that the project is empty of PFA application objects (the previous read-only check found no PFA tables/private schema/migrations).
4. Inventory extensions, existing roles, default privileges, exposed Data API schemas, RLS state and schema owners.
5. Do not proceed if any object differs from the reviewed baseline; reconcile rather than overwrite.

### Phase 1 — core schema

Source candidate: `database/PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql`.

Establish the core request, payment, webhook, acknowledgement, consent, reminder and audit tables; indexes; integrity triggers; RLS; and base private schema.

**Gate:** the v4 file is a review draft, not an approved production migration. Confirm its complete current content and all TODOs. In particular, later files expect columns/tables not all created in the initial core section. Do not assume v4 alone is a complete baseline.

### Phase 2 — order idempotency schema and trigger chain

Source candidates:
- `database/PFA_RAZORPAY_ORDER_IDEMPOTENCY_DRAFT.sql`
- `database/PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql`

Create `payment_order_attempts`, its indexes and immutability/mapping triggers before installing order functions.

**Blocking incompatibility:** the order runtime functions are SECURITY INVOKER and explicitly depend on `pfa_payment_runtime` table/column privileges and RLS. The newer function-only API role draft instead assumes the HTTP login has no direct table privileges. These two models cannot simply be combined. Either retain a deliberately restricted invoker model for order functions and prove all table grants/RLS, or redesign those functions and their owner/call graph as SECURITY DEFINER. Do not give the new API login broad table access just to make the current draft run.

### Phase 3 — refund ledger and donor refund capability

Source candidates:
- `database/PFA_REFUND_LEDGER_FOUNDATION_REVIEW_DRAFT.sql`
- `database/PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql`
- refund capability objects/functions in `database/PFA_PUBLIC_DONATION_INTAKE_FUNCTION_DRAFT.sql`

Create refund request/event tables before refund transaction functions. Create donor refund capability storage before the capability wrapper. Ensure the inner payment-ID refund function is not executable by the public API login.

**Blocking checks:** the public intake draft and refund transaction draft must be reconciled for the exact capability table definition, function ownership, idempotency behaviour, and grants. The capability wrapper currently grants execution to `pfa_payment_runtime`, not the newer `pfa_payment_api` role.

### Phase 4 — public donation intake and policy evidence

Source candidate: `database/PFA_PUBLIC_DONATION_INTAKE_FUNCTION_DRAFT.sql`.

Install policy-version/idempotency/capability tables and required request/consent columns before its function. Confirm the policy JSON is formally approved by PFA and that the published privacy notice, retention schedule, consent wording and policy versions actually exist. Do not insert invented policy snapshots to make the function pass.

**Gate:** until an approved active policy snapshot is installed, public donation intake must remain disabled. The existing PFA policy decisions (any donation amount, any date, no daily sponsorship cap, optional contact details) must be represented accurately in the approved policy document.

### Phase 5 — webhook and payment lifecycle functions

Source candidates:
- `database/PFA_WEBHOOK_FUNCTION_OWNER_ROLE_DRAFT.sql`
- `database/PFA_RAZORPAY_CAPTURED_WEBHOOK_FUNCTION_DRAFT.sql`
- `database/PFA_RAZORPAY_REFUND_WEBHOOK_FUNCTION_DRAFT.sql`

Install prerequisite tables and all trigger functions before transferring ownership. Verify the invoker-trigger chain under the exact NOLOGIN owner role, including order-attempt triggers and payment/request integrity triggers.

**Blocking role conflict:** captured/refund webhook drafts use `pfa_webhook_api_test`; the function-only API role draft grants refund webhook execution to `pfa_payment_api`. Choose one final production boundary and remove test-only grants from the staging release package. Checkout verification is currently owned by `pfa_webhook_function_owner`; confirm that owner has the exact column access it needs.

### Phase 6 — acknowledgement issuance and delivery

Source candidates:
- `database/PFA_ACKNOWLEDGEMENT_OUTBOX_DRAFT.sql`
- `database/PFA_ACKNOWLEDGEMENT_FUNCTION_OWNER_ROLE_DRAFT.sql`
- `database/PFA_ACKNOWLEDGEMENT_DELIVERY_WORKER_FUNCTIONS_DRAFT.sql`

Create the sequence and outbox table before installing issuance/delivery functions. Preserve separate owners:
- `pfa_acknowledgement_function_owner`: acknowledgement issuance/guard trigger only.
- `pfa_ack_delivery_function_owner`: delivery worker functions only.
- `pfa_ack_delivery_worker_api`: EXECUTE-only worker group role.

**Gate:** delivery provider, worker process, secrets, sender identity, consent wording and operational retry/complaint handling must be approved and tested before any actual message is sent. Manual acknowledgement remains possible; do not represent delivery as operational.

### Phase 7 — refund workers

Source candidates:
- `database/PFA_REFUND_SUBMISSION_CLAIM_DRAFT.sql`
- `database/PFA_REFUND_SUBMISSION_WORKER_FUNCTIONS_DRAFT.sql`
- `database/PFA_REFUND_RECONCILIATION_WORKER_FUNCTIONS_DRAFT.sql`

Create/alter all required refund columns before worker functions. Reconciliation adds `reconciliation_claimed_at` and `reconciliation_claim_token`; validate their indexes, lease expiry and retry behaviour. Transfer function ownership only after owner roles and required underlying grants exist.

The three separate worker APIs must remain isolated:
- submission: claim + record outcome;
- reconciliation: claim + defer + record outcome;
- acknowledgement delivery: claim + send context + finalise.

Each NOLOGIN group role needs a separately provisioned LOGIN identity and explicit membership. Do not use a shared `postgres`, `service_role` or function-owner login.

### Phase 8 — final grants and login provisioning

Only after every function is installed and its owner is verified:

1. Revoke PUBLIC, anon, authenticated, service_role and stale runtime EXECUTE grants where not explicitly required.
2. Grant exact signatures to the final API/worker group roles.
3. Create separate LOGIN principals out-of-band and grant membership in only the intended group role.
4. Verify recursive membership closure; reject paths to privileged roles.
5. Verify no runtime login has direct table, sequence, schema CREATE or unrelated function privileges.
6. Verify the private schema is not exposed by Supabase Data API.
7. Keep secrets outside GitHub and never use owner credentials in Render.

## Required design decisions before executable SQL

| Decision | Current evidence | Required resolution |
|---|---|---|
| Payment API role | `pfa_payment_api` draft vs `pfa_payment_runtime` grants | Select canonical group role; align every grant and login membership. |
| Webhook identity | `pfa_webhook_api_test` in function drafts vs `pfa_payment_api` in role draft | Decide shared API login or dedicated webhook login; remove test identity from release. |
| Order function security model | SECURITY INVOKER with table grants vs function-only login design | Choose and test one model; do not mix. |
| Refund inner-function owner | Capability wrapper delegates to payment-ID transaction | Verify owner and exact underlying grants; keep inner function inaccessible to API login. |
| Function owners | Several owner roles have separate RLS and column grants | Verify full call graph, trigger chain, sequence/default privileges and all referenced objects. |
| Policy snapshots | Public intake requires active policy/privacy/retention versions | PFA must approve and supply exact policy documents before activation. |
| Worker logins | API groups are NOLOGIN | Provision separate logins, memberships, connection strings and processes out-of-band. |
| Acknowledgement delivery | SQL drafts exist; provider/runtime not operational | Keep delivery disabled until provider and consent gates pass. |

## Disposable PostgreSQL validation required

Before any Supabase staging DDL, create one ordered migration candidate and run it from a clean PostgreSQL 17 database. Test:
- full migration from empty state and a second-run/idempotency strategy;
- every Node adapter against exact function signatures and return shapes;
- owner role and trigger execution paths using `SET ROLE`;
- function-only API and each worker role's allowed and denied operations;
- no direct table/sequence privileges and no unintended membership paths;
- duplicate/replayed order, capture, refund and webhook events;
- amount/currency mismatch and unknown provider outcomes;
- refund claim expiry/fencing and reconciliation deferral;
- acknowledgement issuance once, consent withdrawal and send-context suppression;
- rollback on any failed trigger or privilege check.

CI against a disposable fixture is not proof of Supabase staging configuration or Render runtime identity.

## Current release boundary

No DDL is authorised or applied by this plan. Do not merge PR #1, deploy a new runtime identity, enable public donation intake, initiate refunds, or activate live Razorpay payments on the strength of this planning document. Preserve the existing SBI UPI route and Sponsor a Day public experience.
