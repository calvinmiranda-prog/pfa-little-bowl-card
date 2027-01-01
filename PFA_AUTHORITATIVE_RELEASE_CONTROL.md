# PFA Little Bowl — authoritative release control and document precedence

**Status: controlling review document for PR #1 and the isolated Razorpay preparation branch.**
**This is documentation only. It is not a PFA policy approval, executable migration, deployment approval, or payment activation.**
**Reviewed against:** `razorpay-backend-prep`, PR #1, and the recorded Render staging configuration as of 31 December 2026.

This document resolves precedence between older notes. It does not silently amend historical audit evidence: dated findings remain historical evidence, while the current state and release gates below control decisions.

## 1. Non-negotiable operating boundary

- Preserve the existing PFA public poster/Sponsor-a-Day experience and SBI UPI route. Do not change the SBI UPI payee or payment flow as part of Razorpay preparation.
- Keep Razorpay checkout dormant until all staging, provider, policy, privacy, operational and release gates are independently satisfied.
- Keep PR #1 draft and unmerged until the release evidence is complete and reviewed.
- No production migration, production credential change, live payment, refund, donor message, DNS cutover or public payment activation is authorised by this document.
- Staging work must use fictional/test data and a dedicated PFA staging project. Never use the existing live PFA donations database as a test target.

## 2. Authoritative PFA business decisions already recorded

These decisions supersede older documents that describe them as undecided:

1. **Primary purpose:** promote/sponsor a day's meal through Sponsor-a-Day.
2. **Donation amount:** donor-entered amount; PFA imposes no minimum, maximum or increment. Razorpay's ₹1 online transaction floor is a provider technical constraint, not a PFA donation minimum.
3. **Date/capacity:** any sponsorship date; no per-day sponsorship cap.
4. **Contact:** donor name is required by the current implementation; phone and email are optional.
5. **Use of donor information:** donation processing, donation records and necessary administration only; no unsolicited marketing.
6. **Communications:** WhatsApp, SMS and email are optional and require separate explicit consent where applicable. Declining optional communications must not block a donation. Consent capture does not mean a delivery provider is operational.
7. **Refunds:** anyone requesting a refund is to be refunded without being asked for a reason. The donor request must not require a reason. Gateway refunds require provider submission and confirmation; offline SBI UPI/bank/cash refunds require a separate controlled manual workflow and evidence.

Do not invent a retention period, tax-deductibility claim, refund completion time, provider fee policy, privacy contact or final donor-facing legal wording. These require PFA confirmation.

## 3. Document precedence and supersession

Use the following precedence when documents disagree:

1. This release-control document for release status, document precedence and gates.
2. The latest dated source-derived audit for the technical component it covers.
3. The current branch source and SQL draft contents for what is implemented in code.
4. Older design drafts and historical audit snapshots, which must be labelled superseded where later evidence contradicts them.

Specific stale statements to treat as historical, not current truth:

- Earlier claims that no donor refund-request route exists are superseded by the later branch implementation described in `PFA_REFUND_AND_PAYMENT_FINALISATION_AUDIT.md`.
- Earlier claims that acknowledgement issuance/outbox logic does not exist are superseded by later acknowledgement/outbox implementation notes in `PFA_RECONCILIATION_AND_ACKNOWLEDGEMENT_AUDIT.md`.
- Earlier claims that the HTTP order route is not wired to idempotency are superseded by the later source correction in `PFA_BACKEND_SCHEMA_COMPATIBILITY_AUDIT.md` and the current `backend/src/server.js`.
- Earlier fixed Sponsor-a-Day amount and PFA-set flexible-donation bounds are superseded by the confirmed donor-entered amount policy and current validators.
- Older notes that the package lockfile is absent are superseded by the later lockfile-completed entry and the committed `backend/package-lock.json`. Do not re-open this gate unless the manifest or lockfile changes.
- CI success on disposable PostgreSQL is evidence only for the exact tested commit and fixtures. It never proves live Supabase installation, Render database readiness, Razorpay Test Mode success, worker deployment or public readiness.

Do not delete historical documents merely to hide contradictions. Add a dated supersession note to them when they are next edited.

## 4. Current implementation versus operational status

| Capability | Branch evidence | Operational status |
|---|---|---|
| Donor request intake and policy validation | HTTP route and SQL function drafts exist | Disabled until approved policy snapshot/privacy/consent configuration is installed |
| Idempotent order creation/recovery | Handler and supporting modules are wired in the preparation branch | Requires installed schema/functions, verified runtime identity, live staging DB connectivity and Razorpay Test Mode evidence |
| Checkout verification | Server-side verification path exists | Browser callback is not proof of payment; only a verified provider event finalises payment |
| Captured-payment webhook | Raw-body HMAC and database function path are drafted/tested | Requires deployed endpoint, configured webhook secret, installed SQL and provider Test Mode validation |
| Donor refund request | Capability-based route and database function drafts exist | Does not itself submit or complete a refund |
| Gateway refund worker/reconciliation | Worker code and SQL drafts exist | Not operational until provider adapter/credentials, worker logins, deployment/scheduling and provider evidence are verified |
| Offline refund | Policy obligation recorded | Manual PFA-controlled workflow and evidence still required |
| Acknowledgement issuance/outbox | SQL draft and worker core exist | No configured email/WhatsApp provider adapter or deployed worker; do not claim messages are sent |
| Staff reconciliation/incident review | Draft workflow and permission matrix exist | Requires approved staff roles, authenticated UI/API and operational alerting |
| Donor receipt retrieval/resend | Not established as complete | Remains a release gate |

## 5. Database architecture — blocking decision

The current drafts describe incompatible caller models:

- `pfa_payment_runtime`: SECURITY INVOKER order functions with direct, column-scoped table privileges and RLS.
- `pfa_payment_api`: function-only API group with no direct table privileges.
- Webhook drafts also reference `pfa_webhook_api_test`, while another draft grants webhook functions to `pfa_payment_api`.
- Public intake and refund capability drafts contain legacy grants to `pfa_payment_runtime`.
- Several SECURITY DEFINER function families require explicit dedicated NOLOGIN owners and verified nested call/trigger privileges.

An EXECUTE grant does not confer the underlying table privileges required by SECURITY INVOKER functions. Therefore the current role drafts must not be concatenated or installed as-is.

**Required resolution before staging DDL:**

1. Produce one function/statement inventory from current Node adapters, worker modules and all SQL function bodies.
2. Choose a single coherent order/API boundary: either retain a deliberately restricted invoker role with exact grants and row-scoped RLS, or convert the relevant function family to SECURITY DEFINER with dedicated least-privilege NOLOGIN owners. Do not mix the two models accidentally.
3. Choose the production webhook caller identity; remove test-only grants from the final candidate.
4. Align every API/worker function grant, revoke and LOGIN membership with one canonical role model.
5. Assign every SECURITY DEFINER function an explicit least-privilege owner; fix empty search_path, schema-qualified references, nested function/trigger privileges and return shapes.
6. Verify role attributes and recursive memberships; no application login may inherit postgres, service_role, authenticator, migration-owner or function-owner privileges.
7. Verify no application login has direct donor/payment/refund table access unless explicitly required by the selected invoker design.
8. Keep separate worker identities for refund submission, refund reconciliation and acknowledgement delivery.
9. Validate default ACLs, PUBLIC EXECUTE revocations, Data API exposed schemas, RLS, sequences, triggers and all function call graphs in a clean disposable PostgreSQL 17 database.
10. Produce one ordered, idempotent migration package and matching read-only evidence queries. Only then request explicit staging migration approval.

The existing `database/PFA_STAGING_INSTALLATION_ORDER.md` is a planning draft, not permission to run its 23 files. Its order must be revised after the role/function architecture is resolved. Do not apply the current list.

## 6. Render and Supabase staging gate

The historical documentation includes snapshots from before the Render service existed. Use live service state and dated deployment records for current operational status, not old README statements.

Known staging facts from the current operational review:

- Render service: `pfa-little-bowl-payments-staging-2ul3.onrender.com`.
- Render's configured health check has been observed as `/health`, while the repository Blueprint specifies `/ready`. Reconcile this mismatch deliberately; do not switch the live health check until database readiness is proven.
- `/health` is process liveness only. `/ready` must prove runtime configuration and a successful PostgreSQL `SELECT 1`.
- Previous readiness logs showed `SELF_SIGNED_CERT_IN_CHAIN`. The backend enforces certificate verification; do not disable TLS validation to make the check pass.
- The backend must use the exact Supabase Session Pooler host and username copied from the Supabase Connect dialog, with the intended session-mode port. Never infer the pooler hostname from the region.
- The deployed runtime must not connect as `postgres` or `service_role`; a restricted, reviewed LOGIN identity and membership closure are required.
- A healthy Supabase project with no PFA application tables is not evidence that the migration has been installed.

Required proof: successful `/ready` response, matching Render deploy commit, verified TLS, correct Session Pooler endpoint, approved restricted runtime identity, and read-only Supabase role/grant/policy/function-owner evidence. Do not expose passwords or full connection strings in screenshots, chat or logs.

## 7. Razorpay Test Mode gate

The previous Test Mode smoke attempt reached Razorpay but returned HTTP 401 BAD_REQUEST_ERROR; no order was created. The immediate credential task is to verify that the GitHub Actions `RAZORPAY_TEST_KEY_ID` and `RAZORPAY_TEST_KEY_SECRET` are a matching pair from the same Test Mode key generation. Never paste either secret into chat.

After the smoke test succeeds, separately validate with fictional data:

- order creation and retrieval;
- receipt-based recovery after an uncertain provider response;
- webhook signature verification and duplicate delivery;
- amount/currency mismatch and terminal-state rejection;
- early webhook retry;
- full refund request, provider submission and provider-confirmed reconciliation;
- timeout/unknown outcomes without duplicate order or refund;
- worker lease expiry and stale-claim fencing.

A successful ₹1 order-create/retrieve smoke test does not prove captured payment, refund or end-to-end readiness.

## 8. Privacy, staff and acknowledgement gates

Before enabling public intake, PFA must approve the final donor-facing privacy notice, consent wording/version, retention schedule, effective dates, privacy contact, receipt wording and any statutory/tax statements. Keep optional contact and channel-consent rules intact.

Before staff operations, approve the application permission matrix, first Owner provisioning/recovery, role-specific access, audit requirements and incident escalation. Supabase project membership must not be treated as a PFA application role.

Before electronic acknowledgements, configure and test a real provider adapter, delivery credentials, worker login, scheduling, retry/recovery and send-time consent checks. No delivery should occur merely because an outbox row exists.

## 9. Release decision and exit criteria

**Current decision: NOT READY for public Razorpay payment activation.**

Staging may proceed only after the database architecture and migration package are reconciled and separately approved. Production/public release requires all of the following:

- coherent, reviewed migration and role model;
- successful staging migration and read-only privilege evidence;
- verified Render `/ready` and current deploy commit;
- successful Razorpay Test Mode order, webhook, refund and reconciliation evidence;
- approved donor-facing privacy/consent/retention and receipt wording;
- operational refund, staff reconciliation, incident alerting and acknowledgement-delivery procedures;
- explicit PFA release approval and a separately reviewed production cutover/rollback plan.

Until then, keep public Razorpay intake disabled, preserve SBI UPI and the Sponsor-a-Day experience, and keep PR #1 draft/unmerged.

## 10. Review record

This file consolidates document precedence and release gates only. It does not claim that any SQL has been applied, any provider call has succeeded, any refund has been made, any acknowledgement has been delivered, or any production setting has changed.

When a later implementation or policy decision changes one of these facts, update this document and the affected component audit in the same documentation change, with the exact commit and evidence reference.


### 1 January 2027 — operational checkpoint

This dated checkpoint supersedes only the operational observations above where explicitly stated; it does not change the release decision or authorise a migration or activation.

- Render service `pfa-little-bowl-payments-staging-2ul3` is reported live. The latest recorded deployment is commit `24808d6697eb6af3ce2e7c82cd4adbcc610f9d13`, and the service is configured to check `/health`. This deployment predates the current preparation-branch head, so it is not evidence that the latest branch code is deployed.
- Render application logs show the Node service starting and listening on port 10000. Those logs establish process startup, not successful `/ready`, restricted database identity, provider credentials or payment functionality.
- GitHub Actions run `53064036435` for commit `2849030bf10eb82039400f7d8c8e30ea014abd7d` was still in progress at the latest check. Steps through the start of `npm test` had passed; no overall CI conclusion is recorded here.
- Supabase staging read-only inspection through both linked account connections returned a permissions error. No migration or database change was made; live role, grant, policy and function-owner evidence therefore remains unverified.
- The previous Razorpay Test Mode order-create attempt returned HTTP 401 BAD_REQUEST_ERROR and created no order. No new successful provider evidence is recorded.
- PR #1 remains open, draft and unmerged. No production migration, live payment, refund, donor communication, DNS cutover or public Razorpay activation has occurred.



### 1 January 2027 — follow-up verification

This follow-up records evidence gathered after the earlier checkpoint. It does not alter the NOT READY release decision or authorise deployment, migration or payment activation.

- On commit `37c6f0c92dd5e82d419de09c54d601fac0ba914b`, GitHub Actions reports all three associated workflows completed successfully: payment backend run #1284, core PostgreSQL 17 validation run #84, and order-owner PostgreSQL 17 validation run #66.
- Render still reports the staging service's latest deployment as commit `24808d6697eb6af3ce2e7c82cd4adbcc610f9d13`, which predates the tested branch commit. The service's configured health check remains `/health`.
- A fresh request initially returned HTTP 503 for both `/health` and `/ready`; after the free service instance started, subsequent requests returned `{"ok":true,"service":"pfa-little-bowl-payments"}` and `{"ok":true,"ready":true}`. The latter exercises the application's PostgreSQL `SELECT 1` readiness check, proving database reachability for the currently configured connection at the time of the successful request. It does not identify or prove the least-privilege role used by that connection.
- The source audit confirms that the current backend still creates one PostgreSQL pool from `DATABASE_URL` and shares it across public donation, refund-request, order, checkout-verification and webhook paths. Separate public API and webhook database logins are therefore not operationally wired. PFA must select a coherent caller-identity model before the role/function migration package and runtime pool wiring can be finalised.
- Supabase live role/grant/policy/function-owner evidence remains unavailable because the linked Supabase inspection actions returned permission errors. No migration was applied.
- PR #1 remains open, draft and unmerged. No production change, live payment, refund, donor communication, DNS cutover or public Razorpay activation occurred.


### 1 January 2027 — isolated API identity implementation and CI evidence

This checkpoint records the Option B separation implemented on the preparation branch. It does not authorise applying SQL to PFA staging, deploying the branch, merging PR #1 or activating payments.

- Branch commit: `ac41e266c3eb26158276fa3afa039e2ab7808822`.
- The backend now accepts separate `DATABASE_URL` and `WEBHOOK_DATABASE_URL` connections, creates separate pools, routes public donation/order/refund-request/checkout-verification calls through the public API pool, routes Razorpay webhook processing through the webhook pool, and checks both pools in readiness.
- The public function-only group role is `pfa_payment_api`; the webhook function-only group role is `pfa_webhook_api`. Each has a narrow function EXECUTE allowlist and no direct public table or sequence privileges in the disposable PostgreSQL 17 CI tests. Webhook API is explicitly denied the public API functions, and public API is denied webhook functions.
- The captured webhook, refund webhook, webhook API allowlist/cross-identity checks, and checkout verification integration all passed in the disposable PostgreSQL 17 workflow after the checkout test was corrected to use `pfa_payment_api` and webhook tests were corrected to use `pfa_webhook_api`.
- On commit `ac41e266c3eb26158276fa3afa039e2ab7808822`, the Cloudflare Pages, core-v4 and order-owner checks completed successfully. The backend workflow completed `npm test` successfully and all preceding SQL role/function checks successfully; the last observed workflow status was still in final container cleanup, so no overall backend workflow conclusion is claimed in this checkpoint.
- The SQL role files remain review drafts. The actual LOGIN principals and passwords have not been provisioned. No Supabase migration has been applied, and the Render staging service has not been updated with `WEBHOOK_DATABASE_URL`. The currently deployed Render commit remains older than this branch.
- Before staging deployment, securely provision two separate restricted LOGIN credentials out-of-band, verify their role memberships and privileges against the live staging database, and configure the two Render environment variables without exposing either credential. Supabase live inspection remains blocked by connector permission errors; no production or live PFA database was touched.
- PR #1 remains draft and unmerged. Public Razorpay remains NOT READY.


### 1 January 2027 — follow-up static role/function audit

This source-level review is limited to the current preparation-branch SQL drafts and installation runbook. It is not a live-database privilege audit, does not prove every trigger path, and does not authorise DDL or deployment.

- The staging installation runbook contains **23** ordered SQL files. The earlier sentence in this document that referred to 22 files was inaccurate and has been corrected.
- The two API group-role drafts are now distinct: `pfa_payment_api` is granted checkout/intake/refund-request functions; `pfa_webhook_api` is granted captured-payment and refund-webhook functions. Both are NOLOGIN groups; the separate LOGIN principals are only illustrative comments and have not been provisioned or verified.
- A concrete least-privilege ownership inconsistency remains: `database/PFA_RAZORPAY_CAPTURED_WEBHOOK_FUNCTION_DRAFT.sql` assigns both `pfa_process_razorpay_captured_payment` **and** `pfa_get_razorpay_checkout_verification` to `pfa_webhook_function_owner`, while the latter is granted to and invoked through `pfa_payment_api`. The webhook function-owner draft grants that owner read access to payment-ledger columns used by checkout verification. This may execute, but it gives the webhook function owner responsibility/access for a public checkout-verification function and contradicts the intended clean separation. The checkout-verification function needs a separately reviewed owner/permission decision before the SQL package can be called coherent.
- The captured-webhook SQL file also contains a stale comment saying its function EXECUTE is granted later to `pfa_payment_api`; the current webhook API role draft instead grants it to `pfa_webhook_api`. Comments and ownership/grant documentation must be reconciled before packaging.
- The reviewed owner-candidate files define dedicated owners for public intake/refund functions, order RPCs, acknowledgement triggers and webhook functions, but none defines a dedicated owner for `pfa_get_razorpay_checkout_verification`. The function is currently attached to the webhook owner as noted above. A checkout-verification owner and its exact minimum column privileges (or a justified existing owner boundary) must be explicitly designed and tested; do not silently reuse the webhook owner.
- The order-owner candidate explicitly acknowledges that its SECURITY DEFINER owner can access non-PII payment metadata across requests and does not provide row-level donor isolation. This is a documented architecture limitation, not evidence of tenant/request isolation; PFA must accept that boundary or require a request-scoped alternative before live use.
- The ordered runbook still installs `PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql` (item 3), which creates `pfa_payment_runtime` with direct column-level payment/request/order/webhook table privileges and RLS policies. The newer Option B API group design uses `pfa_payment_api` as a function-only caller, and the order-owner candidate revokes legacy function EXECUTE from `pfa_payment_runtime`; it does not remove the runtime role's direct table privileges. The runtime-role draft also contains illustrative LOGIN instructions granting `pfa_payment_runtime` to `pfa_payment_api_login`, which conflict with the newer intended membership of `pfa_payment_api`. The final package must explicitly decide whether this legacy role is retired/omitted or retained for a separately justified worker; it must not be granted to the public API login under Option B. Update the runbook and evidence queries to match the chosen model.
- The checkout-verification SECURITY DEFINER function returns the stored Razorpay order ID, amount, currency and payment status for any supplied payment-transaction UUID. The current function has no donor capability, session, or request-ownership check. UUID unpredictability may reduce casual discovery, but it is not an authorization check; the public route's exposure and intended threat model need explicit review. Do not treat this lookup as protected merely because the database caller is restricted.
- The HTTP `/api/payments/verify` route is restricted by exact browser-origin checking and the API-wide rate limiter, then validates the Razorpay checkout HMAC and fetches the provider payment before returning `signature_verified`; it does not itself mark the donation paid. However, browser-origin/CORS enforcement is not user authentication, and the initial database lookup occurs before signature validation. The current test suite verifies invalid signatures do not trigger a provider lookup, but it does not test or establish transaction ownership. Review whether the lookup response is intentionally public checkout metadata, whether its rate limit is adequate, and whether a short-lived checkout capability is needed. Keep the verified webhook as the only authoritative paid-state transition.
- The installation order remains a draft, not a validated canonical migration sequence. The function-owner model, nested trigger/function privileges, LOGIN membership closure and complete call graph still require one clean disposable PostgreSQL 17 run and live staging evidence.
- No SQL was changed or applied in this follow-up. No Supabase permissions were restored, no Render environment variable was added, no deployment was triggered, and PR #1 remains draft/unmerged. Public Razorpay remains **NOT READY**.
