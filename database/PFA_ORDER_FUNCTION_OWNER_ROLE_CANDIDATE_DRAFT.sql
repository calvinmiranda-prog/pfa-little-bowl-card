-- PFA Little Bowl — dedicated order-function owner candidate
-- REVIEW DRAFT ONLY. Do not apply to staging or production.
-- This candidate is exercised by the disposable PostgreSQL 17 CI workflow;
-- CI success is not approval for staging/production installation.
-- Prerequisites: core v4, payment_order_attempts schema, and all trigger
-- functions installed. This file changes the three order RPCs from invoker
-- rights to a dedicated NOLOGIN owner. It is included in CI and the staging
-- runbook, but remains a candidate pending explicit staging security review.
-- 
-- IMPORTANT: the owner requires cross-request non-PII access because the
-- public API has no donor auth identity. Donor name/phone/email, consent,
-- acknowledgement and audit tables are intentionally excluded. This does
-- not provide row-level isolation between donation requests.

begin;

do $role$
begin
  if exists (select 1 from pg_catalog.pg_roles
             where rolname = 'pfa_order_function_owner') then
    raise exception 'pfa_order_function_owner already exists; reconcile manually';
  end if;
end;
$role$;

create role pfa_order_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant pfa_order_function_owner to postgres;

grant usage on schema public, private to pfa_order_function_owner;
-- PostgreSQL requires the new owner to have CREATE on the containing schema
-- at ownership-transfer time. Revoke it immediately after the ALTER OWNERs.
grant create on schema private to pfa_order_function_owner;

-- Parent request financial lookup and payment summary maintained by the
-- existing AFTER payment trigger. No donor identity/contact columns.
grant select (id, amount_paise, currency)
  on public.sponsor_day_requests to pfa_order_function_owner;
grant update (payment_status)
  on public.sponsor_day_requests to pfa_order_function_owner;
grant select (id, amount_paise, currency)
  on public.flexible_donation_requests to pfa_order_function_owner;
grant update (payment_status)
  on public.flexible_donation_requests to pfa_order_function_owner;

-- Payment row creation and order persistence. No ability to retarget
-- request identity or alter financial terms after insert.
grant select (
  id, sponsor_day_request_id, flexible_donation_request_id,
  amount_paise, currency, status, payment_method, gateway,
  gateway_order_id, gateway_payment_id, gateway_event_id,
  verification_source, verified_at, verified_by, verification_reference
) on public.payment_transactions to pfa_order_function_owner;
grant insert (
  sponsor_day_request_id, flexible_donation_request_id, gateway,
  amount_paise, currency, status, payment_method
) on public.payment_transactions to pfa_order_function_owner;
grant update (gateway_order_id, status)
  on public.payment_transactions to pfa_order_function_owner;

-- Durable idempotency attempt state.
grant select (
  id, request_type, request_id, idempotency_key_hash,
  payment_transaction_id, amount_paise, currency,
  provider_order_id, provider_receipt, state, last_error_code,
  reconciled_at, updated_at
) on public.payment_order_attempts to pfa_order_function_owner;
grant insert (
  request_type, request_id, idempotency_key_hash, payment_transaction_id,
  amount_paise, currency, provider_receipt, state
) on public.payment_order_attempts to pfa_order_function_owner;
grant update (
  provider_order_id, state, last_error_code, reconciled_at, updated_at
) on public.payment_order_attempts to pfa_order_function_owner;

-- Existing core-v4 payment integrity trigger pfa_check_payment_request_match
-- checks a processed signed webhook event when status is verified_paid.
-- The order owner never sets verified_paid, but its INSERT/UPDATE trigger path
-- must be able to resolve the referenced event. The owner has read-only access
-- to the minimum non-PII webhook columns.
grant select (provider, provider_event_id, signature_valid, processing_status)
  on public.webhook_events to pfa_order_function_owner;

-- Existing offline-verifier trigger queries admin_profiles. The order RPC
-- never sets offline_authorised, but PostgreSQL still runs the trigger for
-- every payment INSERT/UPDATE. Limit its read to verifier fields only.
grant select (user_id, is_active, role)
  on public.admin_profiles to pfa_order_function_owner;

-- RLS is enabled on these tables by core v4 / the additive order schema.
drop policy if exists pfa_order_owner_request_select on public.sponsor_day_requests;
create policy pfa_order_owner_request_select on public.sponsor_day_requests
  for select to pfa_order_function_owner using (true);
drop policy if exists pfa_order_owner_request_update on public.sponsor_day_requests;
create policy pfa_order_owner_request_update on public.sponsor_day_requests
  for update to pfa_order_function_owner using (true) with check (true);

drop policy if exists pfa_order_owner_donation_select on public.flexible_donation_requests;
create policy pfa_order_owner_donation_select on public.flexible_donation_requests
  for select to pfa_order_function_owner using (true);
drop policy if exists pfa_order_owner_donation_update on public.flexible_donation_requests;
create policy pfa_order_owner_donation_update on public.flexible_donation_requests
  for update to pfa_order_function_owner using (true) with check (true);

drop policy if exists pfa_order_owner_payment_select on public.payment_transactions;
create policy pfa_order_owner_payment_select on public.payment_transactions
  for select to pfa_order_function_owner using (true);
drop policy if exists pfa_order_owner_payment_insert on public.payment_transactions;
create policy pfa_order_owner_payment_insert on public.payment_transactions
  for insert to pfa_order_function_owner with check (true);
drop policy if exists pfa_order_owner_payment_update on public.payment_transactions;
create policy pfa_order_owner_payment_update on public.payment_transactions
  for update to pfa_order_function_owner using (true) with check (true);

drop policy if exists pfa_order_owner_attempt_select on public.payment_order_attempts;
create policy pfa_order_owner_attempt_select on public.payment_order_attempts
  for select to pfa_order_function_owner using (true);
drop policy if exists pfa_order_owner_attempt_insert on public.payment_order_attempts;
create policy pfa_order_owner_attempt_insert on public.payment_order_attempts
  for insert to pfa_order_function_owner with check (true);
drop policy if exists pfa_order_owner_attempt_update on public.payment_order_attempts;
create policy pfa_order_owner_attempt_update on public.payment_order_attempts
  for update to pfa_order_function_owner using (true) with check (true);

drop policy if exists pfa_order_owner_webhook_select on public.webhook_events;
create policy pfa_order_owner_webhook_select on public.webhook_events
  for select to pfa_order_function_owner using (true);

drop policy if exists pfa_order_owner_admin_select on public.admin_profiles;
create policy pfa_order_owner_admin_select on public.admin_profiles
  for select to pfa_order_function_owner using (true);

-- The order functions must exist before this migration is applied.
alter function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  security definer;
alter function private.pfa_attach_razorpay_order(uuid,text)
  security definer;
alter function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  security definer;

alter function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  owner to pfa_order_function_owner;
alter function private.pfa_attach_razorpay_order(uuid,text)
  owner to pfa_order_function_owner;
alter function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  owner to pfa_order_function_owner;

revoke create on schema private from pfa_order_function_owner;

revoke all on function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  from public, anon, authenticated, pfa_payment_runtime;
revoke all on function private.pfa_attach_razorpay_order(uuid,text)
  from public, anon, authenticated, pfa_payment_runtime;
revoke all on function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  from public, anon, authenticated, pfa_payment_runtime;

grant execute on function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  to pfa_payment_api;
grant execute on function private.pfa_attach_razorpay_order(uuid,text)
  to pfa_payment_api;
grant execute on function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  to pfa_payment_api;

commit;

-- Disposable PostgreSQL 17 gates currently exercised by CI; retain and
-- rerun these gates for any change to this candidate:
-- 1. Verify owner attributes and zero memberships in either direction with
--    pfa_payment_api, pfa_payment_runtime, pfa_webhook_function_owner.
-- 2. Verify no donor PII, consent, acknowledgement, audit, DELETE/TRUNCATE,
--    sequence, or unrelated function privileges.
-- 3. Exercise all three RPCs under SET ROLE pfa_payment_api; confirm API role
--    itself has no table privileges and cannot call owner-only trigger funcs.
-- 4. Exercise payment/request-match, payment-status, updated_at and
--    request-summary trigger chains under the SECURITY DEFINER owner.
-- 5. Negative tests: cannot create verified_paid, mutate donor identity,
--    change amount/currency/request, read donor PII, or invoke worker RPCs.
-- 6. Inspect all nested trigger functions and every function called by them.
-- 7. This design still exposes cross-request non-PII payment metadata to the
--    owner. If that is unacceptable, replace it with request-scoped capability
--    functions and prove isolation; do not claim row-level donor isolation.
