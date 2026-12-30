# PFA Little Bowl — production payment database permission design

Status: design decision draft for review. This document is not an executable migration and does not authorise changes to the PFA Supabase project.

## 1. Security objective

The payment API must be able to:
- resolve a public donation request by its opaque request UUID and read only its ID, amount and currency;
- claim and replay an idempotent payment attempt;
- attach or recover a Razorpay order;
- verify a signed webhook and atomically update the payment ledger, webhook event and order attempt;
- allow the existing database triggers to validate the request/payment relationship and maintain the request's payment-status summary.

It must not be able to read donor names, phone numbers, email addresses, dedication/purpose fields, staff profiles or audit history; edit donation financial terms; manage staff; issue refunds; delete financial records; or bypass RLS.

## 2. Chosen runtime identity

Use one dedicated PostgreSQL LOGIN role for the payment backend, provisioned out-of-band:
- NOSUPERUSER
- NOCREATEDB
- NOCREATEROLE
- NOREPLICATION
- NOBYPASSRLS
- not a member of postgres, service_role, authenticator, or any role with broader privileges
- no direct login for schema-owner/migration credentials from the application
- TLS certificate verification required; secret stored only in Render's encrypted environment/secret store.

The backend uses a direct PostgreSQL pool with this identity. Do not use Supabase service_role or postgres as the ordinary runtime connection. The browser receives no database credential.

## 3. Exact least-privilege column inventory

This is the required privilege inventory for the SQL currently present on branch razorpay-backend-prep. Final grants must be generated from and checked against the exact committed query text at implementation time.

| Table | SELECT columns | INSERT columns | UPDATE columns |
|---|---|---|---|
| sponsor_day_requests | id, amount_paise, currency | none | payment_status only |
| flexible_donation_requests | id, amount_paise, currency | none | payment_status only |
| payment_transactions | id, sponsor_day_request_id, flexible_donation_request_id, amount_paise, currency, status, payment_method, gateway, gateway_order_id | sponsor_day_request_id, flexible_donation_request_id, gateway, amount_paise, currency, status, payment_method | gateway_order_id, status, gateway_payment_id, gateway_event_id, verification_source, verified_at |
| payment_order_attempts | id, request_type, request_id, idempotency_key_hash, payment_transaction_id, amount_paise, currency, provider_order_id, provider_receipt, state, last_error_code, reconciled_at, updated_at | request_type, request_id, idempotency_key_hash, payment_transaction_id, amount_paise, currency, provider_receipt, state | provider_order_id, state, last_error_code, reconciled_at, updated_at |
| webhook_events | id, provider, provider_event_id, event_type, signature_valid, processing_status | provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted | processing_status, processed_at |

No DELETE, TRUNCATE, REFERENCES, TRIGGER, schema CREATE, or unrestricted table-level UPDATE is granted. No privileges on admin_profiles, acknowledgements, communication_consents, reminders or admin_audit_log are needed by the public payment API.

PostgreSQL row-locking statements (FOR UPDATE / FOR SHARE) require UPDATE privilege on at least one column of the locked table. The narrow UPDATE columns above also satisfy those lock paths: request.payment_status, payment_transactions.gateway_order_id/status, and payment_order_attempts.state. This detail was observed in disposable PostgreSQL CI and must remain covered by tests.

## 4. RLS policy model — important limitation

The public checkout API has no authenticated donor identity. It receives a random request UUID created by the public donation flow. The payment backend must therefore be able to resolve any valid pending request UUID, but only through the three request columns listed above.

Do not pretend that a policy such as USING (true) is donor-level row isolation: it is not. The test fixture currently uses permissive predicates to exercise the SQL mechanics. Those predicates are CI-only and must not be copied as evidence of production row isolation.

For the first production implementation:
- enable RLS on all five payment/request tables;
- grant the dedicated runtime role only the listed column privileges;
- create policies explicitly TO the dedicated runtime role and separately for SELECT, INSERT and UPDATE;
- keep anon and authenticated without direct grants or policies on these base tables;
- constrain INSERT/UPDATE with table-specific integrity triggers and immutable financial-term guards;
- use the server-side API as the only public interface; validate UUID shape, request type and eligibility, and never accept amount/currency from the browser.

Because the payment runtime must resolve all valid public request IDs, its SELECT policy on request rows is intentionally service-wide, not per-donor. The donor privacy boundary is enforced by column privileges (no PII columns), no public client table access, and the restricted backend API. If PFA requires database-enforced per-request isolation even against a compromised backend credential, replace direct table access with narrowly scoped database functions owned by a dedicated NOLOGIN role and remove direct table grants; that is a separate design requiring a complete function API and security-definer review.

## 5. Trigger and transaction requirements

The v4 request/payment match trigger, request-status summary trigger and order-attempt match trigger are invoker-rights. The CI suite has demonstrated that the current claim, provider-order and webhook flows can execute with a non-superuser, NO-BYPASSRLS role when the required narrow column grants and test policies are present.

Production acceptance must additionally verify:
- trigger functions remain non-callable as ordinary RPC functions;
- function ownership, search_path and schema USAGE are correct;
- request summary trigger can update only payment_status;
- amount/currency/request linkage remain immutable after an attempt;
- webhook signature is checked against the exact raw body before database access;
- webhook event deduplication, payment ledger update and attempt completion are one transaction;
- an early webhook for an order not yet mapped rolls back its event row and returns retryable 503;
- duplicate and concurrent webhooks do not double-apply a payment transition;
- provider timeout/recovery never creates a replacement order without conclusive reconciliation.

Do not convert invoker-rights trigger functions to SECURITY DEFINER as a shortcut. If the function API alternative is selected, each SECURITY DEFINER function needs a dedicated NOLOGIN owner, fixed empty search_path, fully qualified object references, narrow object privileges and negative tests.

## 6. Required negative tests

Run against a disposable PostgreSQL 17 database using the exact production-role DDL and policy predicates:
1. Role has none of SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS.
2. Runtime role cannot SELECT donor_name, phone, email, dedication_message, purpose, staff profiles or audit rows.
3. anon and authenticated cannot directly SELECT/INSERT/UPDATE/DELETE any payment/request base table.
4. Runtime role cannot UPDATE request amount_paise or currency.
5. Runtime role cannot change a payment's request FK, amount, currency or payment_method after insert.
6. Runtime role cannot DELETE or TRUNCATE any financial/evidence row.
7. Runtime role can claim an attempt, replay the same idempotency key, and reject a conflicting key.
8. Runtime role can persist/recover provider order identifiers without creating a second provider order.
9. Runtime role can process valid, duplicate, mismatched and early webhooks atomically.
10. Runtime role cannot create acknowledgements, mark offline payments verified, issue refunds, change staff roles or write arbitrary audit events.
11. Concurrent claims and concurrent duplicate webhooks preserve unique constraints and terminal payment states.
12. Test pooler/session mode, TLS verification, statement timeout, idle transaction timeout and connection limits.

The exact production role DDL and policies must be stored as a reviewed migration and tested before any staging database is modified. CI test fixtures must remain separate from production migrations.

## 7. PFA policy decisions remain separate

Technical configuration must fail closed until PFA approves:
- Sponsor-a-Day amount or pricing structure;
- flexible-donation minimum, maximum and increment;
- online donation minimum;
- date-sharing and daily capacity;
- refund/reversal authorisation;
- donor contact fields, privacy notice, consent and retention;
- acknowledgement/receipt language and any tax-deductibility claims.

Do not substitute a developer-selected default for PFA approval. In particular, the existing ₹100 code-path threshold must remain unconfigured until approved.

## 8. Release gate

No production role, grant, RLS policy, migration, secret, Render service, Razorpay credential, website checkout or DNS change is authorised by this design document. First produce and test the exact role/policy migration in CI; then request PFA's written policy decisions and separate staging acceptance.


## 9. Supabase-specific privilege verification addendum (2026-12-30)

The current Supabase Postgres Roles and Securing your API documentation confirms two additional checks that must be explicit in the staging acceptance evidence:

1. **Recursive role-membership closure:** inspect every direct and indirect membership of each LOGIN role, including grant options and inheritance/set options supported by the deployed PostgreSQL version. Reject any path to `postgres`, `service_role`, `supabase_admin`, `pg_read_all_data`, `pg_write_all_data`, or another privileged role. Verify the effective role after connection, not only the attributes declared on the LOGIN role. The application logins must not be members of migration-owner or worker-owner roles.
2. **Default ACL and PUBLIC function execution:** inspect `pg_default_acl` for objects created by the actual migration owner and inspect effective privileges on every created function. PostgreSQL grants function EXECUTE to `PUBLIC` by default unless explicitly revoked; a schema-level revoke alone does not remove that default. Every SECURITY DEFINER function must explicitly revoke EXECUTE from PUBLIC, anon, authenticated, service_role and unrelated runtime roles, then grant only its dedicated API/worker role. Also inspect table, sequence and schema defaults; do not assume that disabling automatic Data API exposure removes all SQL privileges.
3. **Data API boundary:** confirm the public and private schemas exposed by the Data API. Payment tables and private worker functions must not be exposed as public endpoints. Keep anon/authenticated without base-table privileges; separately verify the effective grants rather than relying on RLS alone.
4. **Connection mode:** validate the actual Render connection using the selected Supabase direct or session-pooler endpoint. The worker's transaction/claim semantics require session-safe behavior; do not use transaction-pooler mode until prepared statements, session state and transaction semantics have been explicitly tested. Require TLS certificate verification and document pool size/timeouts.
5. **Evidence query set:** capture read-only results for role attributes, recursive membership closure, schema/table/column/function/sequence privileges, default ACLs, RLS policies, function owners/configuration, and exposed schemas. Redact role passwords, connection strings and secrets from all evidence.

These checks are a design addendum only. No live PFA Supabase settings, roles, grants, policies, migrations, credentials or Render services were changed by this review.
