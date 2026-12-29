# PFA payment runtime security redesign — review gate

**Status: DESIGN PROPOSAL ONLY. Not an executable migration. No Supabase role, grant, policy, table, function, credential, or deployment has been changed.**

This document supersedes the permissive RLS policy approach in `database/PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql` as the proposed direction for any PFA staging implementation. Keep that file as historical CI evidence only; do not apply it to PFA.

## 1. Decision

Do not deploy the current direct-table runtime role candidate.

Its policies use `USING (true)` / `WITH CHECK (true)`. Although column grants exclude donor names, phone numbers, email addresses and dedication fields, the role can still read non-PII identifiers and amounts for every request and can update the request payment-status column across the whole table. That is wider than a request-scoped public payment workflow should need.

The preferred next design is a **function-mediated database boundary**:

- The Render payment service receives a dedicated LOGIN role with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`.
- That login receives no direct table privileges on donor, payment, refund, webhook, idempotency, staff, consent or audit tables.
- It receives EXECUTE only on a small, explicitly enumerated set of database API functions required by the HTTP payment routes and trusted workers.
- Each privileged function is owned by a dedicated NOLOGIN, non-superuser, non-BYPASSRLS role. It uses `SECURITY DEFINER`, an empty/fixed `search_path`, fully qualified object names, strict input validation, and only the table/column privileges it needs.
- Function ownership and grants must be reviewed so that the owner cannot inherit broad roles or bypass RLS. Do not make the project `postgres` role the general-purpose function owner.
- Functions return only the minimum result fields needed by the caller. They must not return donor PII, internal capability hashes, raw webhook payloads, staff records or audit history.
- The database functions perform related writes atomically and preserve existing lock ordering and idempotency invariants.

This design is a direction for implementation, not proof that the current backend already uses it. The backend currently issues direct SQL statements and will need a deliberate adapter/refactor before this model can be used.

## 2. Required function API inventory

Before writing SQL, produce a statement-to-function map from the actual current backend and worker code. At minimum, assess separate narrowly scoped functions for:

1. **Public donation intake** — create sponsor-day or flexible-donation request; persist only hashed refund capability; record purpose/channel consent events and audit evidence atomically; return the opaque request reference and raw capability only to the caller once.
2. **Checkout claim** — validate the opaque request reference, derive amount/currency from the stored request, enforce the provider's technical minimum, create/replay the idempotent order attempt and payment ledger row, and return only the stable receipt plus the fields needed to call Razorpay.
3. **Provider order attachment/recovery** — attach a validated provider order ID or record an uncertain outcome; do not permit changing request identity or financial terms.
4. **Checkout verification** — verify the checkout signature in the service, fetch provider status, and return a non-authoritative result; never mark paid from browser callback alone.
5. **Webhook processing** — after raw-body HMAC verification, atomically deduplicate the event, validate provider/order/payment/amount/currency against the ledger, and apply only valid state transitions. A valid signed webhook remains authoritative.
6. **Refund request by capability** — accept only the capability hash and idempotency digest, resolve the linked request internally, require exactly one eligible verified-paid payment, and create the full-amount no-reason refund request. Never accept payment/request IDs or amount from the browser as authority.
7. **Refund submission claim/result** — claim one refund attempt with the established lock order, submit outside the database transaction, and record the provider result without treating an uncertain response as final.
8. **Refund reconciliation** — read only the specific pending/manual-review refund and its ledger-derived provider identifiers; finalise only on exact provider confirmation.
9. **Acknowledgement outbox** — enqueue only after verified payment and current consent checks; delivery worker must re-check consent immediately before each optional send.
10. **Operational reconciliation/incident recording** — narrowly scoped append-only incident and status operations, with no general donor export or staff administration.

The actual route and worker SQL must be enumerated before deciding the final function signatures. Do not create a generic function accepting arbitrary table names, SQL, column lists, role names, or arbitrary JSON patches.

## 3. Function security requirements

For every function:

- Record its exact owner, EXECUTE grantees, input types, output columns and touched tables.
- Revoke EXECUTE from `PUBLIC`, `anon`, `authenticated` and `service_role` unless a specific, documented caller requires it.
- Grant EXECUTE only to the dedicated payment login role or a separate worker login role. Prefer separate roles for public payment API and background refund/acknowledgement workers.
- Use a fixed empty `search_path`; schema-qualify all relations, functions, operators where relevant, and types.
- Reject null, malformed, oversized and unexpected inputs; use typed arguments rather than arbitrary JSON where possible.
- Derive amount, currency, request links, provider identifiers, refund amount and actor identity from trusted stored records or verified server context.
- Lock rows in a consistent documented order. Keep external Razorpay calls outside database transactions.
- Make each operation idempotent. A retry must return the existing operation or a safe conflict, never silently create a second order/refund.
- Return generic public errors that do not reveal whether a request, donor, payment, refund capability or provider ID exists.
- Do not log bearer capabilities, raw secrets, full donor PII or unredacted webhook bodies.
- Use a dedicated database owner for these functions with only the exact privileges needed. Verify role membership recursively and ensure no inherited `BYPASSRLS`, superuser or owner privileges undermine the boundary.

A SECURITY DEFINER function is not automatically safe. Ownership, grants, search path, dynamic SQL, row locking and the complete reachable call graph must all be reviewed.

## 4. Required disposable PostgreSQL tests

CI must apply the schema and execute the complete workflows using the exact proposed LOGIN roles, not `postgres`, `service_role`, or a permissive test fixture.

Negative tests must prove that the public payment login cannot:

- SELECT from any donor/payment/refund/webhook/idempotency/staff/consent/audit table directly.
- Read donor name, phone, email, dedication, purpose, raw refund capability, capability hash, staff data or audit history through any function.
- Change request identity, amount, currency, payment method or provider financial terms.
- Mark a payment paid without a signature-valid, matching, processed webhook event.
- Issue a refund by payment ID, request ID, order ID, or caller-supplied amount.
- Send acknowledgements or reminders without verified payment and current channel/purpose consent.
- Create staff, grant roles, disable RLS, alter functions, or access another organisation's data.

Positive and failure-injection tests must cover:

- First donation request and same-key retry; changed-payload replay conflict.
- Capability hash-only persistence and no raw capability in logs/DB.
- Initial checkout claim, same-key replay, competing keys, concurrent requests and transaction rollback.
- Razorpay timeout after provider acceptance, receipt-based recovery and incomplete/multiple/mismatched provider results.
- Webhook before order attachment, normal delivery, duplicate delivery, invalid HMAC, amount/currency mismatch, terminal-state replay and database rollback/retry.
- Full refund request with no reason, duplicate request, provider timeout, pending/failed/processed events, out-of-order events and no second refund submission.
- Refund reconciliation exact-match success, mismatch, incomplete provider listing and no-match/no-resubmission.
- Consent withdrawal between queue and send; no send after withdrawal.
- Staff actor derivation and atomic audit evidence for privileged actions.

Tests must also inspect role attributes, role membership closure, table/sequence/function grants, default privileges, RLS policies, function ownership, exposed schemas, TLS and connection mode.

## 5. Staging sequence and safety gates

1. PFA Owner/Admin creates the dedicated `pfa-payment-staging` Supabase project in the PFA organisation, Mumbai region. The current project creator account is Developer and cannot create an organisation project. Do not use a Sunfleurs project for PFA data.
2. Confirm project owner, backup/PITR options, database connection mode, Data API exposed schemas and default privileges.
3. Finalise the function inventory and threat model from the current backend source.
4. Implement the function API and separate API/worker roles in this Git branch only.
5. Run the full positive and negative integration suite in disposable PostgreSQL 17, then in the newly created staging project using fictional data.
6. Obtain PFA approval for staff access, privacy notice, retention schedule, consent wording, receipt language and operational refund process.
7. Review the complete migration and deployment plan before requesting approval for any staging mutation.
8. Only after staging acceptance, separately plan production migration, backup/rollback, Render deployment, Razorpay Test Mode and eventual production cutover.

No live PFA database migration, role/grant/policy change, Razorpay credential, payment request, refund, Render service, DNS change, PR merge or public payment activation is authorised by this document.

## 6. PFA policy invariants to preserve

- Any donation amount is accepted by PFA; no PFA minimum, maximum or increment is imposed.
- Any date may be sponsored; no per-day sponsorship limit is imposed.
- Donor phone and email are optional.
- Refunds are provided to anyone who asks, without requiring a reason.
- Razorpay's ₹1 technical minimum for an online transaction is a provider constraint, not a PFA policy minimum.
- Existing SBI UPI route `pfatvm@sbi` remains unchanged.
- Do not invent a donor-data retention period or claim tax deductibility without verified PFA documentation.
