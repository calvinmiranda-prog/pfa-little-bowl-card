-- PFA Little Bowl — isolated acknowledgement trigger owner
-- STATUS: REVIEW DRAFT ONLY. Disposable CI only; not approved for staging or production.
-- This role is separate from both pfa_payment_runtime and the Razorpay webhook owner.
-- It exists solely to execute the verified-payment acknowledgement trigger.

begin;

create role pfa_acknowledgement_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage on schema public, private to pfa_acknowledgement_function_owner;

-- Only the contact fields and latest receipt-consent records read by the trigger.
grant select (id, email, phone)
  on public.sponsor_day_requests to pfa_acknowledgement_function_owner;
grant select (id, email, phone)
  on public.flexible_donation_requests to pfa_acknowledgement_function_owner;
grant select (
  id, sponsor_day_request_id, flexible_donation_request_id,
  channel, purpose, consented, event_at
) on public.communication_consents to pfa_acknowledgement_function_owner;

-- The acknowledgement BEFORE trigger checks that the referenced payment is paid.
grant select (id, status)
  on public.payment_transactions to pfa_acknowledgement_function_owner;

-- The function creates one acknowledgement, optional delivery work and an audit event.
-- INSERT ... ON CONFLICT and RETURNING require SELECT on the referenced
-- conflict/return columns; do not grant table-wide acknowledgement reads.
grant select (id, payment_transaction_id, acknowledgement_number)
  on public.acknowledgements to pfa_acknowledgement_function_owner;
grant insert on public.acknowledgements
  to pfa_acknowledgement_function_owner;
grant select (id, acknowledgement_id, channel)
  on public.acknowledgement_delivery_outbox
  to pfa_acknowledgement_function_owner;
grant insert on public.acknowledgement_delivery_outbox
  to pfa_acknowledgement_function_owner;
grant insert on public.admin_audit_log
  to pfa_acknowledgement_function_owner;
grant usage, select on sequence private.pfa_acknowledgement_number_seq
  to pfa_acknowledgement_function_owner;

-- Explicit RLS policies; column grants above remain the column-level boundary.
drop policy if exists pfa_ack_owner_sponsor_select on public.sponsor_day_requests;
create policy pfa_ack_owner_sponsor_select on public.sponsor_day_requests
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_donation_select on public.flexible_donation_requests;
create policy pfa_ack_owner_donation_select on public.flexible_donation_requests
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_consent_select on public.communication_consents;
create policy pfa_ack_owner_consent_select on public.communication_consents
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_payment_select on public.payment_transactions;
create policy pfa_ack_owner_payment_select on public.payment_transactions
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_ack_select on public.acknowledgements;
create policy pfa_ack_owner_ack_select on public.acknowledgements
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_ack_insert on public.acknowledgements;
create policy pfa_ack_owner_ack_insert on public.acknowledgements
  for insert to pfa_acknowledgement_function_owner with check (true);
drop policy if exists pfa_ack_owner_outbox_select on public.acknowledgement_delivery_outbox;
create policy pfa_ack_owner_outbox_select on public.acknowledgement_delivery_outbox
  for select to pfa_acknowledgement_function_owner using (true);
drop policy if exists pfa_ack_owner_outbox_insert on public.acknowledgement_delivery_outbox;
create policy pfa_ack_owner_outbox_insert on public.acknowledgement_delivery_outbox
  for insert to pfa_acknowledgement_function_owner with check (true);
drop policy if exists pfa_ack_owner_audit_insert on public.admin_audit_log;
create policy pfa_ack_owner_audit_insert on public.admin_audit_log
  for insert to pfa_acknowledgement_function_owner with check (true);

-- Transfer the SECURITY DEFINER trigger to this NOLOGIN, non-BYPASSRLS role.
grant create on schema private to pfa_acknowledgement_function_owner;
alter function private.pfa_issue_acknowledgement_after_verified_payment()
  owner to pfa_acknowledgement_function_owner;
revoke create on schema private from pfa_acknowledgement_function_owner;

commit;

-- Deliberately no donor-data SELECT is granted to pfa_webhook_function_owner
-- or pfa_payment_runtime. No table grants are given to the webhook API login.
-- The trigger owner has no UPDATE/DELETE rights and cannot log in.
