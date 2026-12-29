-- PFA Little Bowl — isolated SECURITY DEFINER webhook function-owner role
-- STATUS: REVIEW DRAFT ONLY. NOT APPLIED TO PFA STAGING OR PRODUCTION.
-- Apply only after all prerequisite tables/triggers exist and the two webhook
-- functions have been implemented and reviewed. This file intentionally does
-- not create a LOGIN principal or grant function EXECUTE to an API identity.
--
-- Separate from pfa_payment_runtime: this role must never be granted to the
-- order/refund runtime login. It is a NOLOGIN owner for only the two webhook
-- SECURITY DEFINER functions. The external webhook API login is a separate
-- principal with EXECUTE-only access to those functions.
--
-- Scope: non-PII request/payment/order/refund/webhook fields needed by the
-- function bodies and invoker-rights trigger chain. Donor contact/consent,
-- acknowledgement sequence, acknowledgement/outbox and admin audit access
-- remain with the separate acknowledgement trigger owner.

begin;

create role pfa_webhook_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage on schema public, private to pfa_webhook_function_owner;

-- Parent request: read only the non-PII financial mapping; UPDATE only the
-- summary column used by pfa_sync_request_payment_status().
grant select (id, amount_paise, currency)
  on public.sponsor_day_requests to pfa_webhook_function_owner;
grant update (payment_status)
  on public.sponsor_day_requests to pfa_webhook_function_owner;

grant select (id, amount_paise, currency)
  on public.flexible_donation_requests to pfa_webhook_function_owner;
grant update (payment_status)
  on public.flexible_donation_requests to pfa_webhook_function_owner;

-- Payment lookup, row locking, captured-payment verification and refund
-- reconciliation. No request contact fields or unrestricted table grants.
grant select (
  id, sponsor_day_request_id, flexible_donation_request_id,
  gateway, gateway_order_id, gateway_payment_id,
  amount_paise, currency, status, payment_method
) on public.payment_transactions to pfa_webhook_function_owner;

grant update (
  status, gateway_payment_id, gateway_event_id,
  verification_source, verified_at
) on public.payment_transactions to pfa_webhook_function_owner;

-- Signed, redacted webhook event deduplication and atomic state transition.
grant select (
  id, provider, provider_event_id, event_type,
  signature_valid, processing_status, payload_redacted
) on public.webhook_events to pfa_webhook_function_owner;

grant insert (
  provider, provider_event_id, event_type, signature_valid,
  processing_status, payload_redacted
) on public.webhook_events to pfa_webhook_function_owner;

grant update (processing_status, processed_at, payload_redacted)
  on public.webhook_events to pfa_webhook_function_owner;

-- Match and complete only the persisted order attempt for the verified order.
grant select (
  id, request_type, request_id, payment_transaction_id,
  amount_paise, currency, provider_order_id, state
) on public.payment_order_attempts to pfa_webhook_function_owner;
grant update (state, updated_at, reconciled_at)
  on public.payment_order_attempts to pfa_webhook_function_owner;

-- Refund events may reconcile only an existing authorised full refund request.
grant select (
  id, payment_transaction_id, amount_paise, currency, refund_method,
  status, provider_refund_id, provider_idempotency_key,
  provider_status, provider_failure_code, completed_at, completion_evidence_ref
) on public.payment_refund_requests to pfa_webhook_function_owner;

grant update (
  status, provider_refund_id, provider_status, provider_failure_code,
  completed_at, completion_evidence_ref, updated_at
) on public.payment_refund_requests to pfa_webhook_function_owner;

grant insert on public.payment_refund_events to pfa_webhook_function_owner;

-- A conflicting captured payment is recorded without changing the original
-- payment ledger. The function owner can append, but cannot read or resolve.
grant insert on public.payment_reconciliation_incidents
  to pfa_webhook_function_owner;

-- Explicit RLS policies for this NOLOGIN role. These policies do not grant
-- table privileges; both the grants above and these policies are required.
drop policy if exists pfa_webhook_owner_request_select
  on public.sponsor_day_requests;
create policy pfa_webhook_owner_request_select
  on public.sponsor_day_requests for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_request_summary_update
  on public.sponsor_day_requests;
create policy pfa_webhook_owner_request_summary_update
  on public.sponsor_day_requests for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_donation_select
  on public.flexible_donation_requests;
create policy pfa_webhook_owner_donation_select
  on public.flexible_donation_requests for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_donation_summary_update
  on public.flexible_donation_requests;
create policy pfa_webhook_owner_donation_summary_update
  on public.flexible_donation_requests for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_payment_select
  on public.payment_transactions;
create policy pfa_webhook_owner_payment_select
  on public.payment_transactions for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_payment_update
  on public.payment_transactions;
create policy pfa_webhook_owner_payment_update
  on public.payment_transactions for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_event_select
  on public.webhook_events;
create policy pfa_webhook_owner_event_select
  on public.webhook_events for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_event_insert
  on public.webhook_events;
create policy pfa_webhook_owner_event_insert
  on public.webhook_events for insert
  to pfa_webhook_function_owner with check (true);
drop policy if exists pfa_webhook_owner_event_update
  on public.webhook_events;
create policy pfa_webhook_owner_event_update
  on public.webhook_events for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_attempt_select
  on public.payment_order_attempts;
create policy pfa_webhook_owner_attempt_select
  on public.payment_order_attempts for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_attempt_update
  on public.payment_order_attempts;
create policy pfa_webhook_owner_attempt_update
  on public.payment_order_attempts for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_refund_select
  on public.payment_refund_requests;
create policy pfa_webhook_owner_refund_select
  on public.payment_refund_requests for select
  to pfa_webhook_function_owner using (true);
drop policy if exists pfa_webhook_owner_refund_update
  on public.payment_refund_requests;
create policy pfa_webhook_owner_refund_update
  on public.payment_refund_requests for update
  to pfa_webhook_function_owner using (true) with check (true);

drop policy if exists pfa_webhook_owner_refund_event_insert
  on public.payment_refund_events;
create policy pfa_webhook_owner_refund_event_insert
  on public.payment_refund_events for insert
  to pfa_webhook_function_owner with check (true);

drop policy if exists pfa_webhook_owner_incident_insert
  on public.payment_reconciliation_incidents;
create policy pfa_webhook_owner_incident_insert
  on public.payment_reconciliation_incidents for insert
  to pfa_webhook_function_owner with check (true);

commit;

-- Mandatory post-apply assertions in disposable PostgreSQL 17:
-- 1. role is NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS.
-- 2. no membership path exists from pfa_payment_runtime to this role or vice versa.
-- 3. no SELECT of donor contact fields, communication_consents, acknowledgements,
--    acknowledgement_delivery_outbox, admin_audit_log, or sequence privileges.
-- 4. no DELETE/TRUNCATE or unrelated function EXECUTE.
-- 5. trigger chains work under SET ROLE pfa_webhook_function_owner, including
--    payment-match, request-summary, order-attempt-match and acknowledgement
--    SECURITY DEFINER execution under its separately audited owner.
-- 6. webhook API login has no table/sequence grants and is not a member of
--    pfa_payment_runtime; only the two reviewed webhook functions are executable.
--
-- IMPORTANT: this is a candidate permission boundary, not an executable
-- function implementation or a passing integration test. Do not apply until
-- the full disposable PostgreSQL 17 tests exercise every trigger and rollback.
