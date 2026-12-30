-- PFA public payment API function-only permission candidate.
-- REVIEW DRAFT ONLY. Apply only to an approved disposable/staging database
-- after all referenced function definitions have been reviewed and installed.
-- This creates a NOLOGIN group role for a separately provisioned LOGIN.
-- It does not modify pfa_payment_runtime or any existing role.

begin;

do $role$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname='pfa_payment_api') then
    raise exception 'pfa_payment_api already exists; reconcile existing grants manually';
  end if;
end;
$role$;

create role pfa_payment_api
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit;

grant usage on schema private to pfa_payment_api;

-- Public donation and donor-initiated refund request.
grant execute on function private.pfa_create_public_donation_request(jsonb)
  to pfa_payment_api;
grant execute on function private.pfa_request_full_refund_by_capability(text,text)
  to pfa_payment_api;

-- Payment order claim, provider order persistence and checkout verification.
grant execute on function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  to pfa_payment_api;
grant execute on function private.pfa_attach_razorpay_order(uuid,text)
  to pfa_payment_api;
grant execute on function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  to pfa_payment_api;
grant execute on function private.pfa_get_razorpay_checkout_verification(uuid)
  to pfa_payment_api;

-- Signed Razorpay captured-payment and refund webhook processing.
grant execute on function private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)
  to pfa_payment_api;
grant execute on function private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)
  to pfa_payment_api;

-- The separate LOGIN is provisioned out-of-band. Illustrative only:
-- CREATE ROLE pfa_payment_api_login LOGIN INHERIT
--   NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- GRANT pfa_payment_api TO pfa_payment_api_login;
-- Do not store its password in this file or GitHub.
--
-- This role deliberately receives no direct table, sequence, worker, staff,
-- admin, refund-worker or acknowledgement-worker privileges. A NOLOGIN group
-- role cannot connect by itself; the actual LOGIN must be separately checked.

commit;
