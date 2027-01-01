-- PFA dedicated public-intake and donor-refund SECURITY DEFINER owners.
-- REVIEW CANDIDATE ONLY. Disposable PostgreSQL CI first; never apply live directly.
begin;

create role pfa_public_intake_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant pfa_public_intake_function_owner to postgres;
create role pfa_refund_transaction_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant pfa_refund_transaction_function_owner to postgres;
create role pfa_refund_capability_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant pfa_refund_capability_function_owner to postgres;

grant usage on schema public, private, extensions to
  pfa_public_intake_function_owner,
  pfa_refund_transaction_function_owner,
  pfa_refund_capability_function_owner;

-- Public intake: policy lookup, idempotency replay and capability insertion.
grant select on private.pfa_donation_policy_versions
  to pfa_public_intake_function_owner;
grant select, insert on private.pfa_public_donation_request_idempotency
  to pfa_public_intake_function_owner;
grant insert on private.pfa_donor_refund_capabilities
  to pfa_public_intake_function_owner;

grant insert (sponsorship_date, donor_name, phone, email, dedication_category,
  dedication_message, amount_paise, currency, privacy_notice_version,
  privacy_notice_accepted_at)
  on public.sponsor_day_requests to pfa_public_intake_function_owner;
grant insert (donor_name, phone, email, amount_paise, currency, purpose,
  dedication_message, privacy_notice_version, privacy_notice_accepted_at)
  on public.flexible_donation_requests to pfa_public_intake_function_owner;
grant insert (sponsor_day_request_id, flexible_donation_request_id, channel,
  purpose, consented, source, policy_version, wording_version)
  on public.communication_consents to pfa_public_intake_function_owner;
grant insert on public.admin_audit_log to pfa_public_intake_function_owner;

drop policy if exists pfa_intake_owner_policy_select on private.pfa_donation_policy_versions;
create policy pfa_intake_owner_policy_select on private.pfa_donation_policy_versions
  for select to pfa_public_intake_function_owner using (true);
drop policy if exists pfa_intake_owner_idempotency_select on private.pfa_public_donation_request_idempotency;
create policy pfa_intake_owner_idempotency_select on private.pfa_public_donation_request_idempotency
  for select to pfa_public_intake_function_owner using (true);
drop policy if exists pfa_intake_owner_idempotency_insert on private.pfa_public_donation_request_idempotency;
create policy pfa_intake_owner_idempotency_insert on private.pfa_public_donation_request_idempotency
  for insert to pfa_public_intake_function_owner with check (true);
drop policy if exists pfa_intake_owner_capability_insert on private.pfa_donor_refund_capabilities;
create policy pfa_intake_owner_capability_insert on private.pfa_donor_refund_capabilities
  for insert to pfa_public_intake_function_owner with check (true);

-- RLS is enabled on core public tables; grant only the insert policies used.
drop policy if exists pfa_intake_owner_sponsor_insert on public.sponsor_day_requests;
create policy pfa_intake_owner_sponsor_insert on public.sponsor_day_requests
  for insert to pfa_public_intake_function_owner with check (true);
drop policy if exists pfa_intake_owner_donation_insert on public.flexible_donation_requests;
create policy pfa_intake_owner_donation_insert on public.flexible_donation_requests
  for insert to pfa_public_intake_function_owner with check (true);
drop policy if exists pfa_intake_owner_consent_insert on public.communication_consents;
create policy pfa_intake_owner_consent_insert on public.communication_consents
  for insert to pfa_public_intake_function_owner with check (true);
drop policy if exists pfa_intake_owner_audit_insert on public.admin_audit_log;
create policy pfa_intake_owner_audit_insert on public.admin_audit_log
  for insert to pfa_public_intake_function_owner with check (true);

-- Inner refund transaction: parent/payment lock, refund row/event and audit.
grant select (id, sponsor_day_request_id, flexible_donation_request_id)
  on public.payment_transactions to pfa_refund_transaction_function_owner;
grant update (id) on public.payment_transactions
  to pfa_refund_transaction_function_owner;
grant select (id) on public.sponsor_day_requests
  to pfa_refund_transaction_function_owner;
grant update (id) on public.sponsor_day_requests
  to pfa_refund_transaction_function_owner;
grant select (id) on public.flexible_donation_requests
  to pfa_refund_transaction_function_owner;
grant update (id) on public.flexible_donation_requests
  to pfa_refund_transaction_function_owner;
grant select on public.payment_transactions
  to pfa_refund_transaction_function_owner;
grant select on public.payment_refund_requests
  to pfa_refund_transaction_function_owner;
grant insert (payment_transaction_id, request_key_hash, amount_paise, currency,
  refund_method, status, provider_idempotency_key)
  on public.payment_refund_requests to pfa_refund_transaction_function_owner;
grant insert (refund_request_id, event_type, previous_status, new_status,
  evidence_reference, metadata_redacted)
  on public.payment_refund_events to pfa_refund_transaction_function_owner;
grant insert on public.admin_audit_log to pfa_refund_transaction_function_owner;

drop policy if exists pfa_refund_tx_payment_select on public.payment_transactions;
create policy pfa_refund_tx_payment_select on public.payment_transactions
  for select to pfa_refund_transaction_function_owner using (true);
drop policy if exists pfa_refund_tx_payment_lock on public.payment_transactions;
create policy pfa_refund_tx_payment_lock on public.payment_transactions
  for update to pfa_refund_transaction_function_owner using (true) with check (true);
-- SELECT policies are required as well as UPDATE policies for
-- SELECT ... FOR UPDATE to see and lock the parent request rows.
drop policy if exists pfa_refund_tx_sponsor_select on public.sponsor_day_requests;
create policy pfa_refund_tx_sponsor_select on public.sponsor_day_requests
  for select to pfa_refund_transaction_function_owner using (true);
drop policy if exists pfa_refund_tx_sponsor_lock on public.sponsor_day_requests;
create policy pfa_refund_tx_sponsor_lock on public.sponsor_day_requests
  for update to pfa_refund_transaction_function_owner using (true) with check (true);
drop policy if exists pfa_refund_tx_donation_select on public.flexible_donation_requests;
create policy pfa_refund_tx_donation_select on public.flexible_donation_requests
  for select to pfa_refund_transaction_function_owner using (true);
drop policy if exists pfa_refund_tx_donation_lock on public.flexible_donation_requests;
create policy pfa_refund_tx_donation_lock on public.flexible_donation_requests
  for update to pfa_refund_transaction_function_owner using (true) with check (true);
drop policy if exists pfa_refund_tx_refund_select on public.payment_refund_requests;
create policy pfa_refund_tx_refund_select on public.payment_refund_requests
  for select to pfa_refund_transaction_function_owner using (true);
drop policy if exists pfa_refund_tx_refund_insert on public.payment_refund_requests;
create policy pfa_refund_tx_refund_insert on public.payment_refund_requests
  for insert to pfa_refund_transaction_function_owner with check (true);
drop policy if exists pfa_refund_tx_event_insert on public.payment_refund_events;
create policy pfa_refund_tx_event_insert on public.payment_refund_events
  for insert to pfa_refund_transaction_function_owner with check (true);
drop policy if exists pfa_refund_tx_audit_insert on public.admin_audit_log;
create policy pfa_refund_tx_audit_insert on public.admin_audit_log
  for insert to pfa_refund_transaction_function_owner with check (true);

-- Donor capability wrapper: capability lookup and parent/payment eligibility.
grant select (request_type, request_id, capability_hash)
  on private.pfa_donor_refund_capabilities to pfa_refund_capability_function_owner;
-- SELECT ... FOR SHARE also requires UPDATE privilege on a column; grant only
-- the non-sensitive surrogate id, which the function never changes.
grant update (id) on private.pfa_donor_refund_capabilities
  to pfa_refund_capability_function_owner;
grant select (id) on public.sponsor_day_requests
  to pfa_refund_capability_function_owner;
grant update (id) on public.sponsor_day_requests
  to pfa_refund_capability_function_owner;
grant select (id) on public.flexible_donation_requests
  to pfa_refund_capability_function_owner;
grant update (id) on public.flexible_donation_requests
  to pfa_refund_capability_function_owner;
grant select (id, sponsor_day_request_id, flexible_donation_request_id, status)
  on public.payment_transactions to pfa_refund_capability_function_owner;
grant execute on function private.pfa_request_full_refund(uuid,text)
  to pfa_refund_capability_function_owner;

drop policy if exists pfa_refund_capability_select on private.pfa_donor_refund_capabilities;
create policy pfa_refund_capability_select on private.pfa_donor_refund_capabilities
  for select to pfa_refund_capability_function_owner using (true);
-- The wrapper's parent SELECT ... FOR UPDATE needs SELECT visibility
-- and UPDATE permission/policy to acquire the row lock.
drop policy if exists pfa_refund_capability_sponsor_select on public.sponsor_day_requests;
create policy pfa_refund_capability_sponsor_select on public.sponsor_day_requests
  for select to pfa_refund_capability_function_owner using (true);
drop policy if exists pfa_refund_capability_sponsor_lock on public.sponsor_day_requests;
create policy pfa_refund_capability_sponsor_lock on public.sponsor_day_requests
  for update to pfa_refund_capability_function_owner using (true) with check (true);
drop policy if exists pfa_refund_capability_donation_select on public.flexible_donation_requests;
create policy pfa_refund_capability_donation_select on public.flexible_donation_requests
  for select to pfa_refund_capability_function_owner using (true);
drop policy if exists pfa_refund_capability_donation_lock on public.flexible_donation_requests;
create policy pfa_refund_capability_donation_lock on public.flexible_donation_requests
  for update to pfa_refund_capability_function_owner using (true) with check (true);
drop policy if exists pfa_refund_capability_payment_select on public.payment_transactions;
create policy pfa_refund_capability_payment_select on public.payment_transactions
  for select to pfa_refund_capability_function_owner using (true);

-- Explicitly pin all three SECURITY DEFINER functions to NOLOGIN owners.
grant create on schema private to
  pfa_public_intake_function_owner,
  pfa_refund_transaction_function_owner,
  pfa_refund_capability_function_owner;
alter function private.pfa_create_public_donation_request(jsonb)
  owner to pfa_public_intake_function_owner;
alter function private.pfa_request_full_refund(uuid,text)
  owner to pfa_refund_transaction_function_owner;
alter function private.pfa_request_full_refund_by_capability(text,text)
  owner to pfa_refund_capability_function_owner;
revoke create on schema private from
  pfa_public_intake_function_owner,
  pfa_refund_transaction_function_owner,
  pfa_refund_capability_function_owner;

-- Remove legacy runtime grants; the function-only API group remains the caller.
revoke all on function private.pfa_create_public_donation_request(jsonb)
  from pfa_payment_runtime;
revoke all on function private.pfa_request_full_refund_by_capability(text,text)
  from pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb)
  to pfa_payment_api;
grant execute on function private.pfa_request_full_refund_by_capability(text,text)
  to pfa_payment_api;

commit;
