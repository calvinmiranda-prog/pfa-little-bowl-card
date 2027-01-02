-- PFA Little Bowl — atomic Razorpay refund webhook reconciliation
-- STATUS: EXECUTABLE REVIEW CANDIDATE. Disposable PostgreSQL 17 CI only.
-- Does not create or authorise refunds; it reconciles an existing PFA request.

begin;

grant pfa_webhook_function_owner to postgres;

create or replace function private.pfa_process_razorpay_refund_event(
  p_event_id text,
  p_event_type text,
  p_refund_id text,
  p_payment_id text,
  p_amount_paise bigint,
  p_currency text,
  p_provider_status text,
  p_failure_code text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_initial record;
  v_payment record;
  v_refund record;
  v_event_id uuid;
  v_count integer;
  v_new_status text;
  v_refund_event_type text;
  v_failure_code text;
begin
  if p_event_id is null or pg_catalog.btrim(p_event_id) = ''
     or pg_catalog.length(p_event_id) > 128
     or p_event_type is null
     or p_event_type not in ('refund.created','refund.processed','refund.failed')
     or p_refund_id is null or p_refund_id !~ '^rfnd_[A-Za-z0-9]+$'
     or p_payment_id is null or p_payment_id !~ '^pay_[A-Za-z0-9]+$'
     or p_amount_paise is null or p_amount_paise <= 0
     or p_currency is distinct from 'INR'
     or p_provider_status is null
     or p_provider_status not in ('pending','processed','failed')
     or (p_event_type='refund.created' and p_provider_status <> 'pending')
     or (p_event_type='refund.processed' and p_provider_status <> 'processed')
     or (p_event_type='refund.failed' and p_provider_status <> 'failed')
     or (p_failure_code is not null and pg_catalog.length(p_failure_code)>200) then
    raise exception using errcode='22023', message='Invalid Razorpay refund webhook arguments';
  end if;

  -- Discover mapping without a lock. All mutable rows are then locked in
  -- parent -> payment -> refund order, matching capture and refund-request flows.
  select p.id,p.sponsor_day_request_id,p.flexible_donation_request_id
    into v_initial
    from public.payment_transactions p
   where p.gateway='razorpay' and p.gateway_payment_id=p_payment_id;
  if not found then
    insert into public.webhook_events
      (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted)
    values ('razorpay',p_event_id,p_event_type,true,'rejected',
      pg_catalog.jsonb_build_object('refund_id',p_refund_id,'payment_id',p_payment_id,
        'amount_paise',p_amount_paise,'currency',p_currency,'provider_status',p_provider_status))
    on conflict (provider,provider_event_id) do nothing
    returning id into v_event_id;
    if v_event_id is null then return pg_catalog.jsonb_build_object('action','duplicate'); end if;
    return pg_catalog.jsonb_build_object('action','mapping_not_found');
  end if;

  select count(*)::integer into v_count
    from public.payment_transactions p
   where p.gateway='razorpay' and p.gateway_payment_id=p_payment_id;
  if v_count <> 1 then
    return pg_catalog.jsonb_build_object('action','mapping_not_found');
  end if;
  if (v_initial.sponsor_day_request_id is null) = (v_initial.flexible_donation_request_id is null) then
    return pg_catalog.jsonb_build_object('action','mapping_not_found');
  end if;

  if v_initial.sponsor_day_request_id is not null then
    perform 1 from public.sponsor_day_requests r
     where r.id=v_initial.sponsor_day_request_id for update;
  else
    perform 1 from public.flexible_donation_requests r
     where r.id=v_initial.flexible_donation_request_id for update;
  end if;
  if not found then return pg_catalog.jsonb_build_object('action','request_missing'); end if;

  select p.id,p.sponsor_day_request_id,p.flexible_donation_request_id,
         p.gateway,p.gateway_payment_id,p.amount_paise,p.currency,p.status
    into v_payment
    from public.payment_transactions p
   where p.id=v_initial.id
   for update;
  if not found or v_payment.gateway is distinct from 'razorpay'
     or v_payment.gateway_payment_id is distinct from p_payment_id
     or v_payment.sponsor_day_request_id is distinct from v_initial.sponsor_day_request_id
     or v_payment.flexible_donation_request_id is distinct from v_initial.flexible_donation_request_id then
    return pg_catalog.jsonb_build_object('action','mapping_not_found');
  end if;

  select r.id,r.payment_transaction_id,r.amount_paise,r.currency,
         r.refund_method,r.status,r.provider_refund_id,
         r.provider_idempotency_key,r.provider_status,r.provider_failure_code
    into v_refund
    from public.payment_refund_requests r
   where r.payment_transaction_id=v_payment.id
   for update;
  if not found then
    insert into public.webhook_events
      (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted)
    values ('razorpay',p_event_id,p_event_type,true,'rejected',
      pg_catalog.jsonb_build_object('refund_id',p_refund_id,'payment_id',p_payment_id,
        'amount_paise',p_amount_paise,'currency',p_currency,'provider_status',p_provider_status,
        'incident_type','refund_without_authorised_request'))
    on conflict (provider,provider_event_id) do nothing
    returning id into v_event_id;
    if v_event_id is null then return pg_catalog.jsonb_build_object('action','duplicate'); end if;
    return pg_catalog.jsonb_build_object('action','refund_not_authorised');
  end if;

  insert into public.webhook_events
    (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted)
  values ('razorpay',p_event_id,p_event_type,true,'received',
    pg_catalog.jsonb_build_object('refund_id',p_refund_id,'payment_id',p_payment_id,
      'amount_paise',p_amount_paise,'currency',p_currency,'provider_status',p_provider_status))
  on conflict (provider,provider_event_id) do nothing
  returning id into v_event_id;
  if v_event_id is null then return pg_catalog.jsonb_build_object('action','duplicate'); end if;

  if v_payment.amount_paise <> p_amount_paise
     or v_payment.currency <> p_currency
     or v_refund.amount_paise <> p_amount_paise
     or v_refund.currency <> p_currency then
    update public.webhook_events set processing_status='rejected',processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','amount_mismatch');
  end if;
  if v_payment.status not in ('verified_paid','refunded') then
    update public.webhook_events set processing_status='rejected',processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','payment_state_rejected');
  end if;
  if v_refund.refund_method <> 'gateway'
     or v_refund.provider_refund_id is not null and v_refund.provider_refund_id <> p_refund_id
     or v_refund.status in ('requested','failed')
     or v_refund.provider_idempotency_key is null then
    update public.webhook_events set processing_status='rejected',processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','refund_not_authorised');
  end if;

  if v_refund.status='succeeded' then
    update public.webhook_events set processing_status='processed',processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','already_succeeded');
  end if;

  if v_refund.provider_refund_id is not null and v_refund.provider_refund_id <> p_refund_id then
    update public.webhook_events set processing_status='rejected',processed_at=pg_catalog.now()
     where id=v_event_id;
    return pg_catalog.jsonb_build_object('action','refund_not_authorised');
  end if;

  if p_provider_status='processed' then
    v_new_status := 'succeeded';
    v_refund_event_type := 'provider_succeeded';
  elsif p_provider_status='pending' then
    v_new_status := case when v_refund.status='manual_review' then 'manual_review' else 'provider_pending' end;
    v_refund_event_type := 'provider_pending';
  else
    -- PFA's refund promise remains open; a provider failure is not a donor-policy denial.
    v_new_status := 'manual_review';
    v_refund_event_type := 'provider_failed';
  end if;

  v_failure_code := case when p_provider_status='failed' then p_failure_code else null end;
  update public.payment_refund_requests
     set status=v_new_status,
         provider_refund_id=p_refund_id,
         provider_status=p_provider_status,
         provider_failure_code=v_failure_code,
         completed_at=case when v_new_status='succeeded' then pg_catalog.now() else completed_at end,
         completion_evidence_ref=case when v_new_status='succeeded' then 'razorpay_event:'||p_event_id else completion_evidence_ref end,
         updated_at=pg_catalog.now()
   where id=v_refund.id;

  insert into public.payment_refund_events
    (refund_request_id,event_type,previous_status,new_status,provider_event_id,
     evidence_reference,metadata_redacted)
  values (v_refund.id,v_refund_event_type,v_refund.status,v_new_status,p_event_id,
    'razorpay_event:'||p_event_id,
    pg_catalog.jsonb_build_object('provider_refund_id',p_refund_id,
      'provider_status',p_provider_status,'failure_code',v_failure_code));

  if v_new_status='succeeded' and v_payment.status='verified_paid' then
    update public.payment_transactions set status='refunded'
     where id=v_payment.id;
  end if;

  update public.webhook_events set processing_status='processed',processed_at=pg_catalog.now()
   where id=v_event_id;

  return pg_catalog.jsonb_build_object(
    'action',case when v_new_status='succeeded' then 'processed'
                  when v_new_status='provider_pending' then 'provider_pending'
                  else 'provider_failed' end);
end;
$fn$;

grant create on schema private to pfa_webhook_function_owner;
alter function private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)
  owner to pfa_webhook_function_owner;
revoke create on schema private from pfa_webhook_function_owner;
revoke all on function private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)
  from public,anon,authenticated,service_role,pfa_payment_runtime;
-- Refund webhook EXECUTE is granted by the consolidated API role migration.

commit;
