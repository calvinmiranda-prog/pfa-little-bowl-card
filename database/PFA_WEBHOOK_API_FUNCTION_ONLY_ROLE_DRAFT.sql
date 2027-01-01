-- PFA isolated Razorpay webhook API group role.
-- REVIEW DRAFT ONLY. Apply only after both SECURITY DEFINER webhook functions
-- and their dedicated function owner have been reviewed and installed.
-- The LOGIN principal and password are provisioned out-of-band.
begin;
do $role$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname='pfa_webhook_api') then
    raise exception 'pfa_webhook_api already exists; reconcile existing grants manually';
  end if;
end;
$role$;
create role pfa_webhook_api
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit;
grant usage on schema private to pfa_webhook_api;
grant execute on function private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)
  to pfa_webhook_api;
grant execute on function private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)
  to pfa_webhook_api;
-- Provision a separate LOGIN out-of-band and grant only this group:
-- CREATE ROLE pfa_webhook_api_login LOGIN INHERIT
--   NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- GRANT pfa_webhook_api TO pfa_webhook_api_login;
-- Do not grant pfa_payment_api or any function-owner/worker role to this LOGIN.
commit;
