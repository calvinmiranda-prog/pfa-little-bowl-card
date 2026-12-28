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
