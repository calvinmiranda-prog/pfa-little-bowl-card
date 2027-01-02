-- PFA Little Bowl — isolated checkout-verification function owner.
-- REVIEW DRAFT ONLY. Apply only after disposable PostgreSQL 17 tests and
-- staging security review. No LOGIN is created by this file.
--
-- This owner is deliberately separate from the webhook owner. It can read
-- only the non-PII fields returned by the browser checkout verification
-- function. It cannot mark payments paid or read donor contact/consent data.

begin;

do $role$
begin
  if exists (select 1 from pg_catalog.pg_roles
             where rolname = 'pfa_checkout_verification_function_owner') then
    raise exception 'pfa_checkout_verification_function_owner already exists; reconcile manually';
  end if;
end;
$role$;

create role pfa_checkout_verification_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant pfa_checkout_verification_function_owner to postgres;

grant usage on schema public, private
  to pfa_checkout_verification_function_owner;

grant select (id, gateway, gateway_order_id, amount_paise, currency, status)
  on public.payment_transactions
  to pfa_checkout_verification_function_owner;

drop policy if exists pfa_checkout_verification_owner_payment_select
  on public.payment_transactions;
create policy pfa_checkout_verification_owner_payment_select
  on public.payment_transactions for select
  to pfa_checkout_verification_function_owner using (true);

-- PostgreSQL requires CREATE on the containing schema during ownership
-- transfer. Revoke it immediately after the transfer.
grant create on schema private
  to pfa_checkout_verification_function_owner;

alter function private.pfa_get_razorpay_checkout_verification(uuid)
  owner to pfa_checkout_verification_function_owner;

revoke create on schema private
  from pfa_checkout_verification_function_owner;

commit;

-- Required assertions:
-- * owner is NOLOGIN and has only SELECT on the six listed payment columns.
-- * no table-wide SELECT, INSERT, UPDATE, DELETE, TRUNCATE or sequence access.
-- * no donor contact, consent, refund or webhook-event access.
-- * no membership path to/from pfa_webhook_function_owner or API LOGIN roles.
-- * function remains SECURITY DEFINER with an empty search_path.
