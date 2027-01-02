# PFA payment backend database access model — proposal

Status: design only. No roles, grants, policies, functions, tables, or secrets have been changed in Supabase.

## Live project checkpoint (read-only inspection)

Project `pfa-donations` (`idnfbrbwvqntbjjdrtju`) reports `ACTIVE_HEALTHY`, PostgreSQL 17.12. The `public` and `private` schemas currently contain no application tables. The connected SQL role was `postgres`. Supabase's built-in `service_role` has `BYPASSRLS`; `authenticated` and `anon` do not. No PFA application migration has been executed.

## Decision: do not run the payment API as `postgres` or `service_role`

The backend must not use a database-owner connection or a browser-exposed key. Supabase `service_role` bypasses RLS and is too broad for the ordinary payment API. Keep it out of the browser entirely and avoid it for routine server requests.

Preferred target for evaluation: a dedicated Postgres login role for the payment service, with no superuser, no role-creation, no database-creation, and no RLS-bypass attributes. It receives only the minimum table/column privileges needed by the payment routes and explicit RLS policies scoped to that role.

This is a direct Postgres backend connection model, not a Supabase client-side `anon` or `authenticated` session. Store its connection secret only in the backend host's secret manager. Never commit it or paste it into chat.

## Proposed permission boundary

| Object | Payment backend needs | Explicitly not granted |
|---|---|---|
| `sponsor_day_requests` | SELECT only `id, amount_paise, currency`; UPDATE only `payment_status` for trigger summary | donor name, phone, email, dedication, general request edits, DELETE |
| `flexible_donation_requests` | SELECT only `id, amount_paise, currency`; UPDATE only `payment_status` for trigger summary | donor name, phone, email, purpose, dedication, general request edits, DELETE |
| `payment_transactions` | SELECT fields required for order/verification/webhook lookup; INSERT the minimum initial-attempt fields; UPDATE only provider identifiers and permitted payment state/evidence fields | DELETE, TRUNCATE, changing request link/amount/currency/method after insert |
| `webhook_events` | INSERT verified, redacted event metadata; SELECT/UPDATE only the fields required for deduplication and processing state | donor PII, raw unredacted payloads, DELETE, TRUNCATE |
| `payment_order_attempts` (future) | SELECT/INSERT/UPDATE for idempotency claim, state and provider reconciliation | donor-facing access, DELETE, TRUNCATE |
| `admin_profiles` and other staff tables | None for public payment routes | all staff/role administration |
| `admin_audit_log` | No direct arbitrary write until an atomic trusted audit workflow is designed | unrestricted audit insert/update/delete |

The exact payment transaction column list must be finalised from the route SQL and the idempotency implementation before grants are written. Avoid granting broad table-level UPDATE if column-level grants can enforce the boundary.

## Trigger strategy

The current v4 summary trigger is an invoker-rights trigger function. It updates the linked request's `payment_status` and reads payment transaction rows. With a restricted backend role, that trigger will fail unless the role has those exact privileges and passes RLS.

Initial proposal: keep the trigger invoker-rights and grant the dedicated payment role only:
- SELECT on the request identity/amount/currency columns needed by validation;
- SELECT on the payment ledger fields needed by the summary calculation;
- UPDATE on the request `payment_status` column only;
- explicit RLS policies for that database role on the exact rows/tables required.

This is preferable to casually converting the trigger to SECURITY DEFINER owned by a superuser. If the RLS policies cannot safely support the trigger, redesign it as a narrowly scoped database function with a dedicated NOLOGIN owner, fixed empty search_path, tightly limited object privileges, and a separately reviewed RLS/ownership model. Do not use a superuser-owned SECURITY DEFINER function as a shortcut.

Important: column grants do not replace RLS. Both layers must be tested under the exact role used by the deployed backend. Trigger execution context, RLS policy role matching, and ownership must be verified in a disposable test schema before applying the design to PFA.


## Additional findings from the current backend/schema cross-check

The following are concrete blockers, not hypothetical permission tidy-ups:

1. **The v4 migration does not create `payment_order_attempts`.** The separate idempotency SQL file is still a draft. The current claim and provider-order modules cannot run against the live PFA project until that additive schema is reviewed, parser-tested, and applied in an approved staging environment.
2. **The v4 migration deliberately grants no donor/payment table access to `anon` or `authenticated`.** The idempotency table draft enables RLS but creates no policies or grants. This is a sound deny-by-default starting point, but it means the payment service needs a separate, explicitly designed database-role access path.
3. **The v4 `pfa_check_payment_request_match()` trigger is invoker-rights.** The insert into `payment_transactions` requires the executing role to read the linked request row (including `amount_paise` and `currency`) for its `FOR SHARE` check. The runtime role must be able to do that without exposing donor columns or allowing donor-table reads outside the intended request.
4. **The v4 `pfa_sync_request_payment_status()` trigger is invoker-rights and updates the request summary.** Payment INSERT/UPDATE therefore also needs a safe path for the trigger to read the ledger and update only the linked request's `payment_status`. A column grant alone is not enough if RLS blocks the row; a broad request UPDATE grant is not acceptable.
5. **The idempotency trigger is also invoker-rights.** `pfa_check_order_attempt_matches_payment()` reads `payment_transactions` with `FOR SHARE`. The payment service needs the exact read access required by this trigger when inserting/updating an attempt. The order-attempt table also needs RLS policies and grants for the dedicated role; none are present in the draft.
6. **The webhook route has a multi-table transaction.** It inserts/deduplicates and updates `webhook_events`, locks and reads `payment_transactions`, updates payment evidence/status, then completes `payment_order_attempts`. Every table privilege, column privilege, RLS policy and trigger side effect must work under the same restricted runtime role. Testing only with the Supabase `postgres` role would prove nothing about the production permission boundary.
7. **The `/api/payments/orders` route is now wired to the idempotent claim/recovery handler on the preparation branch.** It requires `Idempotency-Key`, claims the durable attempt before provider calls, and returns a fail-closed 503 when `PFA_ONLINE_MINIMUM_AMOUNT_PAISE` is absent. This is branch code only: the live PFA service has not been deployed, the additive table is not installed in the PFA project, and the server still needs approved production database privileges and policy configuration. Do not deploy or enable it as a production payment endpoint yet.

### Required proof before wiring the route

Run the complete transaction tests using the exact proposed dedicated runtime role against a disposable PostgreSQL/Supabase staging project. Include: initial claim; same-key replay; same key with changed request/amount; competing keys for one request; concurrent claims; provider timeout; provider accepts order then connection drops; recovery by receipt; webhook arrives before/after order persistence; duplicate webhook; already-verified webhook repair; denied donor-field reads; and denied broad request edits. Record the role attributes, grants, policies and trigger ownership in the test report.

Do not solve these blockers by granting broad access to `service_role`, using `postgres` as the runtime login, disabling RLS, or making trigger functions SECURITY DEFINER without a separate least-privilege ownership review.


## Disposable PostgreSQL 17 validation update (2026-12-29)

The exact v4 review SQL and the additive order-attempt SQL were copied to this isolated preparation branch with their review-only/draft warnings preserved. GitHub Actions now starts a fresh PostgreSQL 17 service for each CI run, creates only a minimal Supabase-compatible `auth` fixture and roles, then applies both SQL files in order.

Latest successful run:
- [PostgreSQL integration CI](https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52386203056)
- The full v4 schema parsed and executed in the disposable database.
- The additive `payment_order_attempts` draft parsed and executed after v4.
- Integration checks exercised request/payment linkage, amount and identity immutability, invalid completion without a provider order ID, uniqueness, valid `creating -> created -> completed` progression, and RLS enabled on the attempts table.
- The fixture created a `pfa_payment_runtime` role with `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, and `NOBYPASSRLS`; the test confirmed those attributes and confirmed that the role cannot read donor fields under the current deny-by-default grants.

**Scope limitation:** this is a syntax/schema and deny-by-default role check, not proof that the restricted role can perform the real order/webhook workflow. The current SQL intentionally grants it no payment-table privileges or RLS policies. The v4 and idempotency triggers' invoker-rights side effects have not yet been validated under a working least-privilege runtime permission set. Do not infer production readiness from this CI pass.


### Restricted-role claim workflow test (CI-only permissions)

A second CI-only permission fixture was added, and the actual `claimOrderAttempt()` module was run with `SET ROLE pfa_payment_runtime` against PostgreSQL 17. The latest run passed:
- [Restricted-role PostgreSQL integration run](https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52386643391)
- A first order claim succeeded through the real v4 and idempotency triggers.
- Replaying the same idempotency key returned the existing in-progress attempt instead of inserting another.
- A different key for the same request was rejected as a conflict.
- Donor fields remained inaccessible to the runtime role.
- The role remained non-superuser and `NOBYPASSRLS`.

This exposed an important PostgreSQL privilege detail: `SELECT ... FOR SHARE` / `FOR UPDATE` requires UPDATE privilege on at least one column of the locked table. In the test fixture, narrow column grants were needed for request `payment_status`, payment `gateway_order_id`, and attempt `state` to support the lock paths and trigger side effects. These are test-only grants/policies, not an approved production policy. They must be reviewed against the full webhook and provider-order update workflows before production grants can be drafted.

**Still unproven:** full webhook processing under the restricted role; provider order persistence and reconciliation under the role; event-table privileges and row-level policies; concurrent claims; and the exact production RLS predicates. The CI policy fixture uses permissive row predicates solely to test the mechanics and must not be copied into production.

## Required tests before any migration

1. Connect using the proposed backend login and prove it is not superuser, not a role creator, not database creator, and not BYPASSRLS.
2. Confirm the role cannot read donor name, phone, email, dedication, purpose, or staff profiles.
3. Confirm it can read only the amount/currency/request ID needed for checkout.
4. Confirm it can insert a payment attempt but cannot alter the request ID, amount, currency or payment method after insertion.
5. Confirm it can attach provider IDs and perform only allowed status transitions.
6. Confirm webhook deduplication, event processing and payment verification work in one transaction.
7. Confirm the payment summary trigger can update only `payment_status`, while no general request edit is possible.
8. Confirm it cannot read or mutate other organisations' data if the model later becomes multi-tenant.
9. Confirm it cannot issue refunds, acknowledge donations, manage staff, export donor data, or read audit logs.
10. Confirm all denied actions fail even when called directly, bypassing the website UI.

## Deployment/operations requirements

- Use a dedicated connection secret in Render or the eventual backend host's encrypted environment/secret store.
- Prefer Supabase's supported connection pooler/session mode appropriate to the backend runtime; validate prepared statements and transaction behavior with the selected pooler.
- Require TLS certificate validation. Do not disable SSL verification in production.
- Restrict network exposure where supported; rotate the database password if it is ever exposed.
- Set connection pool size and statement/idle timeouts conservatively.
- Monitor database connection usage and failed permission checks.
- Keep schema-owner credentials separate from the runtime payment role.
- Document a break-glass recovery process and audit every privileged change.

## Open gates

- PFA must approve the donor/payment field matrix and business rules.
- The v4 SQL remains a review draft and needs a parser/staging test.
- The final order-idempotency schema is not yet part of v4.
- The backend must be changed to require an idempotency key and safely recover uncertain provider order creation.
- The exact Supabase connection mode and backend host are not yet selected/validated.
- Razorpay Test Mode integration and role-based DB tests remain outstanding.

No SQL migration, role creation, grant, RLS policy, deployment, PR merge, DNS change, or live payment activation is authorised by this document.


## 2026-12-29 CI validation update — provider order and webhook paths

The disposable PostgreSQL 17 CI suite now passes the provider-order and webhook integration tests under the dedicated test-only `pfa_payment_runtime` role:
- [Provider-order integration run](https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52387704785)
- [Webhook permission and integration run](https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52388217505)

The provider-order test exercises initial order persistence and stale-attempt recovery without a second provider create call. The webhook test verifies HMAC before database access, processes a valid `order.paid` event in one transaction, marks the ledger `verified_paid`, completes the linked order attempt, and acknowledges a duplicate event without applying a second transition.

Important limits:
- These tests use fictional records and a disposable PostgreSQL service.
- CI-only grants and permissive row policies test the database mechanics; they are not an approved production access model.
- No Razorpay Test Mode request was made; provider API behaviour and receipt-recovery pagination still need Test Mode validation.
- No production Supabase migration, role/grant/policy change, backend deployment, public-page cutover, PR merge, or live payment activation occurred.
- PFA approval of the business rules and staff/data access matrix remains outstanding.


### Early webhook delivery retry test — passed (2026-12-29)

- [Corrected early-webhook retry CI run](https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52389201916)
- The test now constructs a structurally valid, correctly HMAC-signed `order.paid` webhook for an order ID that is not yet mapped to a PFA payment transaction.
- The processor returns HTTP 503 and rolls back the deduplication event row, allowing Razorpay's retry to be processed after the order mapping is persisted.
- The normal mapped webhook then verifies the payment, completes the attempt, and duplicate delivery is acknowledged.
- This is a disposable PostgreSQL/fictional-data integration test only; no Razorpay API request, PFA production database write, deployment, or live payment activation occurred.

The next implementation gate remains the HTTP order-creation route: the existing route still creates a fresh payment transaction/order per call and does not use the tested idempotency claim/recovery modules. It must be replaced and tested end-to-end before any payment endpoint is deployed. The frontend currently has no Razorpay checkout flow on the sponsor page; the SBI UPI path remains the only presented payment method.


## 2026-12-29 follow-up — request-summary trigger proven in disposable CI

A new integration assertion now runs the real `claimOrderAttempt()` flow under `SET ROLE pfa_payment_runtime` after applying the v4 review schema and the additive idempotency draft. It checks that:
- The runtime role inserts a pending online payment transaction.
- The v4 invoker-rights AFTER trigger reads the linked payment ledger and updates the linked request's `payment_status` to `pending`.
- The runtime role still cannot read donor name, phone, email or dedication fields.
- The role remains non-superuser and `NOBYPASSRLS`, and the existing privilege-boundary assertions still pass.

Successful CI run: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52395107767

This closes the previously open *mechanical trigger execution* question for the specific CI permission fixture. It does not approve that fixture for production: its RLS policies use permissive `USING (true)` / `WITH CHECK (true)` predicates, and its grants were assembled to exercise the workflow. Production needs row-scoped policies, reviewed column grants, a dedicated login role, and a least-privilege review of every order, provider recovery and webhook statement.

The next permission review should compare the complete SQL statement inventory for:
- initial claim and idempotency replay/conflict;
- provider order attachment and uncertain-outcome reconciliation;
- webhook event deduplication, payment row locking, evidence update and attempt completion;
- request-summary trigger reads/updates.

No role, grant, RLS policy, migration, secret, deployment, DNS or payment setting was changed in the PFA Supabase project by this CI work.


## Documentation correction — idempotent order handler wiring

The preparation branch's `backend/src/server.js` now imports `createOrderHandler` and wires `POST /api/payments/orders` to the idempotent `claimOrderAttempt()` / `createOrRecoverOrder()` path. The route requires an `Idempotency-Key` and passes the server-side `PFA_ONLINE_MINIMUM_AMOUNT_PAISE` configuration. If no minimum is configured, the claim function fails closed before opening a database connection.

The earlier statement in this document that the idempotent handler was not wired is superseded by the corrected finding above. This is only the Git branch state; it does not mean the route is deployed or usable against the current PFA Supabase project. The additive table and production grants/policies are still absent there, and no PFA-approved payment minimum has been supplied.


## 2026-12-29 hardening amendments
- The base v4 review migration now revokes Supabase's observed broad default privileges for future public tables, sequences and functions created by the project `postgres` role, including default function EXECUTE from `PUBLIC`. It also revokes direct access to core donor/payment tables from `service_role`; the payment backend uses the dedicated NOLOGIN runtime group instead.
- The webhook runtime grant is column-scoped, including only the redacted payload field needed for incident evidence updates. It does not have table-wide SELECT or INSERT.
- The public refund API can execute only `pfa_request_full_refund_by_capability(text,text)`. The inner payment-ID transaction `pfa_request_full_refund(uuid,text)` is not executable by the runtime role; it is called internally by its SECURITY DEFINER owner after capability resolution.
- These changes passed disposable PostgreSQL 17 CI and do not alter the live PFA Supabase project.
