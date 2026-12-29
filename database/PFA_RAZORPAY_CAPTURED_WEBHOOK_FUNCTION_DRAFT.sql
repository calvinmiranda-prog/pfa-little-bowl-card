-- PFA Little Bowl — captured Razorpay payment webhook transaction
-- STATUS: EXECUTABLE REVIEW CANDIDATE. Disposable PostgreSQL 17 CI only.
-- Not approved for PFA staging/production. Refund webhook function is separate.
--
-- The webhook API role receives EXECUTE only. The SECURITY DEFINER owner is
-- the existing NOLOGIN pfa_webhook_function_owner. Ordinary invoker-rights
-- payment/order triggers therefore execute with this restricted owner identity;
-- acknowledgement issuance remains under its separately audited owner.

begin;

create or replace function private.pfa_process_razorpay_captured_payment(
  p_event_id text,
  p_order_id text,
  p_payment_id text,
  p_amount_paise bigint,
  p_currency text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_initial record;
  v_payment record;
  v_attempt record;
  v_parent_found boolean := false;
  v_parent_id uuid;
  v_count integer;
  v_event_id uuid;
  v_existing_payment_id text;
begin
  if p_event_id is null or pg_catalog.btrim(p_event_id) = ''
     or pg_catalog.length(p_event_id) > 128
     or p_order_id is null or p_order_id !~ '^order_[A-Za-z0-9]+$'
     or p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]+$'
     or p_amount_paise is null or p_amount_paise <= 0
     or p_currency is distinct from 'INR' then
    raise exception using errcode = '22023',
      message = 'Invalid captured-payment webhook arguments';
  end if;

  -- Discover only the candidate identity without locking. The established
  -- global lock order is donation parent -> payment -> order attempt.
  select p.id, p.sponsor_day_request_id, p.flexible_donation_request_id
    into v_initial
    from public.payment_transactions p
   where p.gateway = 'razorpay' and p.gateway_order_id = p_order_id;

  if not found then
    return pg_catalog.jsonb_build_object('action','order_not_linked');
  end if;

  select count(*)::integer into v_count
    from public.payment_transactions p
   where p.gateway = 'razorpay' and p.gateway_order_id = p_order_id;
  if v_count <> 1 then
    return pg_catalog.jsonb_build_object('action','ambiguous_order');
  end if;

  if (v_initial.sponsor_day_request_id is null)
       = (v_initial.flexible_donation_request_id is null) then
    return pg_catalog.jsonb_build_object('action','invalid_mapping');
  end if;

  if v_initial.sponsor_day_request_id is not null then
    perform 1 from public.sponsor_day_requests r
     where r.id = v_initial.sponsor_day_request_id for update;
  else
    perform 1 from public.flexible_donation_requests r
     where r.id = v_initial.flexible_donation_request_id for update;
  end if;
  if not found then
    return pg_catalog.jsonb_build_object('action','request_missing');
  end if;

  select p.id, p.sponsor_day_request_id, p.flexible_donation_request_id,
         p.gateway, p.gateway_order_id, p.gateway_payment_id,
         p.amount_paise, p.currency, p.status, p.payment_method
    into v_payment
    from public.payment_transactions p
   where p.id = v_initial.id
   for update;
  if not found
     or v_payment.gateway is distinct from 'razorpay'
     or v_payment.gateway_order_id is distinct from p_order_id
     or v_payment.sponsor_day_request_id is distinct from v_initial.sponsor_day_request_id
     or v_payment.flexible_donation_request_id is distinct from v_initial.flexible_donation_request_id then
    return pg_catalog.jsonb_build_object('action','invalid_mapping');
  end if;

  -- Event uniqueness serializes concurrent delivery of the same provider
  -- event. Store only the minimum redacted provider metadata.
  insert into public.webhook_events
    (provider, provider_event_id, event_type, signature_valid,
     processing_status, payload_redacted)
  values
    ('razorpay', p_event_id, 'order.paid', true, 'received',
     pg_catalog.jsonb_build_object(
       'order_id',p_order_id,'payment_id',p_payment_id,
       'amount_paise',p_amount_paise,'currency',p_currency))
  on conflict (provider, provider_event_id) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object('action','duplicate');
  end if;

  if v_payment.amount_paise <> p_amount_paise
     or v_payment.currency <> p_currency then
    update public.webhook_events
       set processing_status='rejected', processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','amount_mismatch');
  end if;

  if v_payment.status = 'verified_paid' then
    if v_payment.gateway_payment_id = p_payment_id then
      update public.webhook_events
         set processing_status='processed', processed_at=pg_catalog.now()
       where id=v_event_id;

      select a.id,a.state,a.provider_order_id
        into v_attempt
        from public.payment_order_attempts a
       where a.payment_transaction_id=v_payment.id
         and a.provider_order_id=p_order_id
       for update;

      if found and v_attempt.state in ('created','reconciliation_required') then
        update public.payment_order_attempts
           set state='completed', reconciled_at=pg_catalog.now(),
               updated_at=pg_catalog.now()
         where id=v_attempt.id;
      elsif found and v_attempt.state <> 'completed' then
        raise exception 'Matching order attempt has an invalid terminal state';
      end if;
      return pg_catalog.jsonb_build_object('action','already_verified');
    end if;

    update public.webhook_events
       set processing_status='rejected',
           payload_redacted=payload_redacted ||
             pg_catalog.jsonb_build_object(
             'incident_type','conflicting_captured_payment_id',
             'existing_gateway_payment_id',v_payment.gateway_payment_id,
             'conflicting_gateway_payment_id',p_payment_id),
           processed_at=pg_catalog.now()
     where id=v_event_id;

    insert into public.payment_reconciliation_incidents
      (provider, provider_event_id, payment_transaction_id, gateway_order_id,
       original_gateway_payment_id, conflicting_gateway_payment_id,
       amount_paise, currency, incident_type)
    values
      ('razorpay',p_event_id,v_payment.id,p_order_id,
       v_payment.gateway_payment_id,p_payment_id,p_amount_paise,p_currency,
       'conflicting_captured_payment_id')
    on conflict do nothing;

    return pg_catalog.jsonb_build_object('action','conflicting_payment');
  end if;

  if v_payment.status not in ('created','pending','verification_required') then
    update public.webhook_events
       set processing_status='rejected', processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','state_rejected');
  end if;

  -- A provider payment ID already linked to another ledger row is an
  -- inconsistent mapping. Do not fabricate an incident whose "original"
  -- payment ID would equal the conflicting ID; reject for staff reconciliation.
  select p.gateway_payment_id into v_existing_payment_id
    from public.payment_transactions p
   where p.gateway='razorpay' and p.gateway_payment_id=p_payment_id
     and p.id <> v_payment.id;
  if found then
    update public.webhook_events
       set processing_status='rejected',
           payload_redacted=payload_redacted ||
             pg_catalog.jsonb_build_object('incident_type','payment_id_already_linked'),
           processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','invalid_mapping');
  end if;

  -- v4's BEFORE trigger requires processed+signature_valid evidence before
  -- the verified_paid update. Both writes remain in this transaction.
  update public.webhook_events
     set processing_status='processed', processed_at=pg_catalog.now()
   where id=v_event_id;

  update public.payment_transactions
     set gateway_payment_id=p_payment_id,
         gateway_event_id=p_event_id,
         verification_source='gateway_webhook',
         verified_at=pg_catalog.now(),
         status='verified_paid'
   where id=v_payment.id;

  -- Payment is already locked, so the order-attempt trigger's FOR SHARE
  -- lookup follows the established parent -> payment -> attempt lock order.
  select a.id,a.state,a.provider_order_id
    into v_attempt
    from public.payment_order_attempts a
   where a.payment_transaction_id=v_payment.id
     and a.provider_order_id=p_order_id
   for update;

  if found then
    if v_attempt.state in ('created','reconciliation_required') then
      update public.payment_order_attempts
         set state='completed', reconciled_at=pg_catalog.now(),
             updated_at=pg_catalog.now()
       where id=v_attempt.id;
    elsif v_attempt.state <> 'completed' then
      raise exception 'Matching order attempt has an invalid state';
    end if;
  end if;

  return pg_catalog.jsonb_build_object('action','processed');
end;
$fn$;

alter function private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)
  owner to pfa_webhook_function_owner;

revoke all on function private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime;

-- Disposable CI API identity. Production must provision a distinct LOGIN
-- principal out-of-band and grant it only this function and the refund function.
do $role$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname='pfa_webhook_api_test') then
    create role pfa_webhook_api_test nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end;
$role$;

grant usage on schema private to pfa_webhook_api_test;
grant execute on function private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)
  to pfa_webhook_api_test;


-- Minimal lookup for browser checkout verification. This confirms the saved
-- order and ledger amount only; it never marks a payment paid. The verified
-- webhook remains the sole authoritative paid-state transition.
create or replace function private.pfa_get_razorpay_checkout_verification(
  p_payment_transaction_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_payment record;
begin
  if p_payment_transaction_id is null then
    raise exception using errcode = '22023',
      message = 'Payment transaction ID is required';
  end if;

  select p.gateway_order_id, p.amount_paise, p.currency, p.status
    into v_payment
    from public.payment_transactions p
   where p.id = p_payment_transaction_id
     and p.gateway = 'razorpay';

  if not found then
    return pg_catalog.jsonb_build_object('found',false);
  end if;

  return pg_catalog.jsonb_build_object(
    'found',true,
    'orderId',v_payment.gateway_order_id,
    'amountPaise',v_payment.amount_paise,
    'currency',v_payment.currency,
    'status',v_payment.status
  );
end;
$fn$;

alter function private.pfa_get_razorpay_checkout_verification(uuid)
  owner to pfa_webhook_function_owner;

revoke all on function private.pfa_get_razorpay_checkout_verification(uuid)
  from public, anon, authenticated, service_role, pfa_payment_runtime;

grant execute on function private.pfa_get_razorpay_checkout_verification(uuid)
  to pfa_webhook_api_test;


commit;
