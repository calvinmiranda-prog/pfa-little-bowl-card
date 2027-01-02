-- PFA Little Bowl — dedicated payment runtime role and RLS policy candidate
-- STATUS: REVIEW DRAFT. Applied and validated in disposable PostgreSQL 17 CI, including the restricted-role payment flow and negative privilege checks. Still not approved for PFA production.
-- Apply only after the v4 schema and payment_order_attempts schema.
-- The role is NOLOGIN. Provision a separate LOGIN principal out-of-band and
-- grant membership only after inspecting the deployment's connection model.
--
-- SECURITY SCOPE:
-- The public payment API resolves requests by opaque request UUID, without a
-- donor login. Therefore this role can see the non-PII payment/request columns
-- for all requests. RLS policies below are role-scoped, not donor-scoped.
-- Donor PII is excluded by column grants. If PFA requires per-request isolation
-- against a compromised backend credential, replace direct access with a
-- reviewed request-scoped database function API; do not claim these policies
-- provide donor-level row isolation.

begin;

-- Deliberately fail if this role already exists: reusing an existing role
-- could preserve unknown column grants or memberships. Reconcile it manually.
create role pfa_payment_runtime
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage on schema public to pfa_payment_runtime;

-- Remove any table-level privileges before installing the narrow column grants.
revoke all privileges on table
  public.sponsor_day_requests,
  public.flexible_donation_requests,
  public.payment_transactions,
  public.payment_order_attempts,
  public.webhook_events
from pfa_payment_runtime;

-- Donation requests: resolve eligibility and maintain only the summary status.
grant select (id, amount_paise, currency),
      update (payment_status)
on public.sponsor_day_requests to pfa_payment_runtime;

grant select (id, amount_paise, currency),
      update (payment_status)
on public.flexible_donation_requests to pfa_payment_runtime;

-- Payment ledger: no donor PII, no retargeting or financial-term changes.
grant select (
  id, sponsor_day_request_id, flexible_donation_request_id,
  amount_paise, currency, status, payment_method, gateway, gateway_order_id,
  gateway_payment_id
)
on public.payment_transactions to pfa_payment_runtime;

grant insert (
  sponsor_day_request_id, flexible_donation_request_id, gateway,
  amount_paise, currency, status, payment_method
)
on public.payment_transactions to pfa_payment_runtime;

-- gateway_order_id/status also provide the narrow UPDATE privilege needed by
-- SELECT ... FOR SHARE / FOR UPDATE lock paths in the trigger and webhook flow.
grant update (
  gateway_order_id, status, gateway_payment_id, gateway_event_id,
  verification_source, verified_at
)
on public.payment_transactions to pfa_payment_runtime;

-- Durable idempotency and provider reconciliation state.
grant select (
  id, request_type, request_id, idempotency_key_hash,
  payment_transaction_id, amount_paise, currency,
  provider_order_id, provider_receipt, state, last_error_code,
  reconciled_at, updated_at
)
on public.payment_order_attempts to pfa_payment_runtime;

grant insert (
  request_type, request_id, idempotency_key_hash, payment_transaction_id,
  amount_paise, currency, provider_receipt, state
)
on public.payment_order_attempts to pfa_payment_runtime;

grant update (
  provider_order_id, state, last_error_code, reconciled_at, updated_at
)
on public.payment_order_attempts to pfa_payment_runtime;

-- Only redacted, verified webhook metadata is stored by the application.
-- The webhook table stores only redacted provider metadata (never donor PII).
-- Column-scoped access for the webhook dedupe/update statements. The payload
-- is redacted provider metadata; the runtime does not receive table-wide
-- SELECT/INSERT rights. RETURNING reads only the generated event id.
grant select (
  id, provider, provider_event_id, event_type, signature_valid,
  processing_status, payload_redacted
)
on public.webhook_events to pfa_payment_runtime;

grant insert (
  provider, provider_event_id, event_type, signature_valid,
  processing_status, payload_redacted
)
on public.webhook_events to pfa_payment_runtime;

grant update (processing_status, processed_at, payload_redacted)
on public.webhook_events to pfa_payment_runtime;

-- Explicit RLS policies. The backend has no donor identity; request rows are
-- visible only to this non-login role, and only through the granted columns.
-- UPDATE is restricted to the summary/status columns by column privileges.
drop policy if exists pfa_payment_runtime_select on public.sponsor_day_requests;
create policy pfa_payment_runtime_select on public.sponsor_day_requests
  for select to pfa_payment_runtime using (true);
drop policy if exists pfa_payment_runtime_update on public.sponsor_day_requests;
create policy pfa_payment_runtime_update on public.sponsor_day_requests
  for update to pfa_payment_runtime using (true) with check (true);

drop policy if exists pfa_payment_runtime_select on public.flexible_donation_requests;
create policy pfa_payment_runtime_select on public.flexible_donation_requests
  for select to pfa_payment_runtime using (true);
drop policy if exists pfa_payment_runtime_update on public.flexible_donation_requests;
create policy pfa_payment_runtime_update on public.flexible_donation_requests
  for update to pfa_payment_runtime using (true) with check (true);

drop policy if exists pfa_payment_runtime_select on public.payment_transactions;
create policy pfa_payment_runtime_select on public.payment_transactions
  for select to pfa_payment_runtime using (true);
drop policy if exists pfa_payment_runtime_insert on public.payment_transactions;
create policy pfa_payment_runtime_insert on public.payment_transactions
  for insert to pfa_payment_runtime with check (true);
drop policy if exists pfa_payment_runtime_update on public.payment_transactions;
create policy pfa_payment_runtime_update on public.payment_transactions
  for update to pfa_payment_runtime using (true) with check (true);

drop policy if exists pfa_payment_runtime_select on public.payment_order_attempts;
create policy pfa_payment_runtime_select on public.payment_order_attempts
  for select to pfa_payment_runtime using (true);
drop policy if exists pfa_payment_runtime_insert on public.payment_order_attempts;
create policy pfa_payment_runtime_insert on public.payment_order_attempts
  for insert to pfa_payment_runtime with check (true);
drop policy if exists pfa_payment_runtime_update on public.payment_order_attempts;
create policy pfa_payment_runtime_update on public.payment_order_attempts
  for update to pfa_payment_runtime using (true) with check (true);

drop policy if exists pfa_payment_runtime_select on public.webhook_events;
create policy pfa_payment_runtime_select on public.webhook_events
  for select to pfa_payment_runtime using (true);
drop policy if exists pfa_payment_runtime_insert on public.webhook_events;
create policy pfa_payment_runtime_insert on public.webhook_events
  for insert to pfa_payment_runtime with check (true);
drop policy if exists pfa_payment_runtime_update on public.webhook_events;
create policy pfa_payment_runtime_update on public.webhook_events
  for update to pfa_payment_runtime using (true) with check (true);

commit;

-- OUT-OF-BAND LOGIN PROVISIONING (illustrative; do not paste a password here):
--   CREATE ROLE pfa_payment_api_login LOGIN INHERIT
--     NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
--   GRANT pfa_payment_runtime TO pfa_payment_api_login;
-- Store its generated credential only in the backend secret manager.
-- Do not grant this login membership in postgres, service_role or authenticator.
--
-- Before production: inspect existing grants/role memberships; ensure no PUBLIC
-- grants or inherited memberships widen access; verify TLS and pooler mode.
-- This role must never be used by the browser.
