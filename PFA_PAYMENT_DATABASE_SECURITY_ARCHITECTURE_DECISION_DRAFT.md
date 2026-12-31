# PFA Little Bowl — payment database security architecture decision record

**Status:** Architecture decision for continued disposable-CI engineering; not a staging or production approval.  
**Branch:** `razorpay-backend-prep`  
**Scope:** Database identities and function execution boundaries for public donation intake, order creation, payment verification, Razorpay webhooks, refunds, acknowledgements and background workers.

## 1. Decision

Adopt a **split-identity, narrowly owned database-function architecture**. Do not unify all payment operations under `pfa_payment_runtime`, and do not grant the public API login direct membership in worker or function-owner roles.

The architecture has four distinct classes:

1. **Public API login/group** — a non-superuser LOGIN provisioned outside Git; it receives EXECUTE only on reviewed public-facing database functions. It receives no direct donor/payment/refund table or sequence privileges.
2. **Function-owner roles** — dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS roles, each owning only a small set of SECURITY DEFINER functions. Each owner receives only the exact underlying object privileges and RLS policies needed by its function and trigger call graph.
3. **Worker login/group identities** — separate identities for refund submission, refund reconciliation and acknowledgement delivery. They must not be members of the public API group and must not share credentials.
4. **Schema/migration owner** — privileged deployment identity used only for reviewed migrations, never by Render application traffic or workers.

This is the target architecture. The exact role/function inventory and SQL must still pass the gates in this record before any staging installation.

## 2. Evidence from the current branch

The following source files were inspected on the preparation branch:

- `database/PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql`
- `database/PFA_ORDER_FUNCTION_OWNER_ROLE_CANDIDATE_DRAFT.sql`
- `database/PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql`
- `database/PFA_WEBHOOK_FUNCTION_OWNER_ROLE_DRAFT.sql`
- `database/PFA_PUBLIC_INTAKE_REFUND_FUNCTION_OWNERS_DRAFT.sql`
- `database/PFA_RAZORPAY_CAPTURED_WEBHOOK_FUNCTION_DRAFT.sql`
- `database/PFA_RAZORPAY_REFUND_WEBHOOK_FUNCTION_DRAFT.sql`
- `database/PFA_SECURITY_DEFINER_OWNERSHIP_CLOSURE_REVIEW_DRAFT.md`
- `database/PFA_RAZORPAY_WEBHOOK_FUNCTION_CONTRACT_DRAFT.md`
- `PFA_PAYMENT_DATABASE_ACCESS_MODEL_DRAFT.md`

Observed facts:

- The legacy `pfa_payment_runtime` candidate has direct column-scoped table grants and role-scoped RLS policies. Its policies use broad `USING (true)` / `WITH CHECK (true)` predicates. It is a CI mechanics fixture, not a production row-isolation policy.
- The order-function-owner candidate transfers three order RPCs to `pfa_order_function_owner`, and grants EXECUTE to `pfa_payment_api`. The owner still has cross-request non-PII visibility by design; it does not provide donor/request-level isolation.
- The public API function-only candidate grants EXECUTE on public intake, refund request, order and webhook functions to `pfa_payment_api`, but that is only safe when every referenced SECURITY DEFINER function has a reviewed dedicated owner and complete trigger-call-graph permissions.
- The webhook owner candidate is distinct from `pfa_payment_runtime`. It is designed for non-PII webhook/payment/refund processing and excludes donor contact/consent, acknowledgement and audit access.
- Current webhook SQL grants its functions to a CI identity named `pfa_webhook_api_test`, not the proposed production `pfa_payment_api`. That is a CI/role-wiring discrepancy to resolve, not permission to grant both identities broadly.
- Public intake and refund request SECURITY DEFINER functions have separate owner candidates. These owners and their nested calls must be validated, not inferred from the public API EXECUTE grant.
- The acknowledgement trigger has its own SECURITY DEFINER execution context and owner. It must retain the separate access required for contact/consent checks, acknowledgement/outbox and audit writes.
- Refund submission and reconciliation worker functions have dedicated worker-owner drafts. Their LOGIN identities and operational execution remain separate from public API access.
- The order runtime and webhook function-owner candidates contain broad role-targeted RLS predicates. Their table/column grants are narrow, but the predicates are not row-scoped. This design therefore does not claim protection between individual donor requests if a backend credential is compromised.

## 3. Role and function boundary

| Area | Execution identity / owner | API or worker caller | Boundary |
|---|---|---|---|
| Public donation intake | `pfa_public_intake_function_owner` | `pfa_payment_api` | Insert approved request/consent/idempotency/capability records; no general donor reads |
| Donor refund request | `pfa_refund_capability_function_owner` calling `pfa_refund_transaction_function_owner` | `pfa_payment_api` | Capability-scoped refund request; no public direct payment/refund table access |
| Order claim, attach and reconciliation marker | `pfa_order_function_owner` | `pfa_payment_api` | Atomic idempotency and order state operations; no donor contact/consent access |
| Checkout verification lookup | Dedicated minimal read-only owner to be confirmed | `pfa_payment_api` | Return only order ID, amount, currency and status; never mark payment paid |
| Captured-payment and refund webhook processing | `pfa_webhook_function_owner` | Dedicated webhook API group/login; final group name to be standardised | Verify/record signed event and atomically reconcile payment/refund state |
| Acknowledgement issuance trigger | `pfa_acknowledgement_function_owner` | Trigger only | Consent-aware acknowledgement/outbox/audit writes; no API login access |
| Refund submission | Dedicated refund-submission function owner | Refund-submission worker login/group | Submit only an existing authorised full-refund request |
| Refund reconciliation | Dedicated refund-reconciliation function owner | Refund-reconciliation worker login/group | Reconcile provider evidence; no public API execution |
| Acknowledgement delivery | Dedicated acknowledgement-delivery owner | Acknowledgement worker login/group | Deliver only consent-eligible queued messages |
| Schema migrations | Separate privileged migration identity | Deployment operator only | No runtime use |

**Important:** The table is the target boundary, not a claim that all roles/functions already exist in one executable, passing migration. Exact SQL signatures and grants must be checked against the current source files before a consolidated migration is authored.

## 4. Explicitly rejected designs

- Do not use `postgres`, `service_role`, a superuser or a BYPASSRLS role for Render payment traffic.
- Do not give the webhook API login membership in `pfa_payment_runtime`.
- Do not make the webhook API login a member of any function-owner or worker role.
- Do not grant donor contact/consent, acknowledgement, audit, staff or sequence access to the webhook API login.
- Do not grant a public API login direct base-table access merely to make SECURITY INVOKER or trigger code work.
- Do not leave SECURITY DEFINER functions owned by the migration executor or a privileged LOGIN role.
- Do not copy permissive CI RLS predicates into PFA staging or production.
- Do not claim row-level donor isolation from role-scoped policies that use `true`.

## 5. Required reconciliation before final SQL

### 5.1 Canonical public API role

Choose one production webhook API group name and update the webhook SQL/CI fixtures accordingly. The current `pfa_webhook_api_test` name must remain explicitly test-only or be removed from production grants. The final public API LOGIN must inherit only the intended API group and have no other membership path.

### 5.2 Checkout verification ownership

The checkout verification function currently appears in the webhook function SQL and is assigned to `pfa_webhook_function_owner`. Decide whether it belongs to a separate minimal read-only owner or to an already reviewed owner. Do not leave this as an accidental consequence of file placement.

### 5.3 Function owner closure

For every SECURITY DEFINER function, record:
- exact signature and owner;
- fixed search_path (empty or an explicitly reviewed safe path);
- EXECUTE grantees, including PUBLIC, anon, authenticated, service_role and API/worker roles;
- direct table/column/sequence privileges and RLS policies of the owner;
- every nested function and trigger reached;
- whether nested calls execute as invoker or definer;
- whether the owner can read donor PII or access unrelated tables;
- whether any role membership, default ACL or schema CREATE privilege widens authority.

The public intake/refund owner candidates and acknowledgement owner need the same scrutiny as webhook/order owners.

### 5.4 Trigger graph and lock ordering

Preserve the evidenced parent request → payment transaction → order-attempt/refund row lock order. The captured-payment function must mark the signed webhook event processed before changing the payment to `verified_paid`, in the same transaction, so the v4 validation trigger can verify the evidence. Request-summary and acknowledgement triggers must succeed under their actual owner contexts. Any trigger error must roll back the complete webhook transaction.

### 5.5 RLS and donor isolation

The current CI fixtures prove privilege mechanics, not production isolation. Before staging, decide whether cross-request non-PII visibility to function owners is acceptable. If not, redesign around request-scoped capabilities/functions and prove that the caller cannot enumerate or mutate unrelated request IDs. A broad `USING (true)` policy is not an acceptable substitute.

### 5.6 Worker separation

Inventory each worker RPC, owner, LOGIN/group and scheduled runner. Verify that worker credentials cannot call public intake/order functions and that public API credentials cannot call worker RPCs. Keep provider secrets in the worker/backend secret manager only.

## 6. Disposable PostgreSQL 17 acceptance gates

The complete candidate migration must be applied to a clean disposable PostgreSQL 17 database and tested with the exact intended LOGIN identities (or equivalent SET ROLE tests plus a separately verified LOGIN membership graph).

Required assertions:

1. No runtime/API/worker LOGIN is superuser, role creator, database creator, replication-capable or BYPASSRLS.
2. No API or worker LOGIN owns a SECURITY DEFINER function.
3. No membership path gives the public API login access to runtime-table, webhook-owner, acknowledgement-owner, refund-worker or migration-owner privileges.
4. API login has no direct table/sequence privileges and can execute only its explicitly listed public functions.
5. Webhook login can execute only the captured-payment and refund-event functions; it cannot read/write base tables or sequences directly.
6. Every SECURITY DEFINER function has the expected NOLOGIN owner and fixed search_path.
7. No PUBLIC/anon/authenticated/service_role execution path remains unless explicitly required and separately justified.
8. Each function owner has no unrelated table, donor PII, staff, audit or sequence privileges.
9. All invoker-rights triggers reached by each SECURITY DEFINER function work under the function owner; acknowledgement trigger work succeeds under its separate owner.
10. Public donation, order claim/replay/conflict, provider order attachment/recovery, checkout verification, captured-payment webhook, duplicate webhook, early webhook retry, refund request, refund submission, refund reconciliation and acknowledgement outbox tests all pass.
11. Negative tests deny donor PII reads, request identity/amount/currency mutation, unrelated request access where required, direct API table access, worker RPC calls from API identities and public RPC calls from worker identities.
12. Concurrency, idempotency, terminal-state and rollback tests pass, including a forced acknowledgement/outbox failure during captured-payment processing.
13. Read-only catalog evidence records role attributes, memberships, function owners, function ACLs, table/column ACLs, policies, default ACLs, schema ACLs and sequence ACLs.

CI evidence must distinguish:
- parser/schema pass;
- function/trigger permission pass;
- full business workflow pass;
- negative security assertions;
- provider Test Mode integration.

A green SQL syntax run alone is not a security or release pass.

## 7. Implementation sequence

1. Freeze the role/function inventory and canonical API/worker group names.
2. Reconcile all function signatures, owners and grants with the current SQL and Node adapters.
3. Build one ordered candidate migration bundle with role creation, owner privileges, RLS policies, function definitions, ownership transfers, EXECUTE grants, and revocation of temporary schema CREATE.
4. Add catalog-based security assertions and full transaction/rollback tests to disposable PostgreSQL CI.
5. Run the entire clean-database CI suite and record exact commit/run IDs.
6. Only after CI passes, prepare a staging installation plan and read-only post-install evidence queries.
7. Obtain explicit PFA staging authorisation before applying anything to the staging project.
8. Keep production migration, Render deployment, Razorpay activation, PR merge and public payment cutover as separate explicit release gates.

## 8. Current release decision

**Database security architecture: direction selected; implementation not closed.**

The split-identity architecture is the coherent direction supported by the current branch drafts. The migration is not ready to install because role naming, checkout-verification ownership, complete function-owner closure, worker identity wiring, production RLS predicates and full disposable role/trigger tests remain unresolved.

No SQL was applied to Supabase. No role, grant, RLS policy, secret, Render environment variable, Razorpay setting, public route, refund or donor communication was changed by this decision record. PR #1 must remain draft/unmerged and public Razorpay activation remains blocked.
