-- PFA Little Bowl — atomic Razorpay order lifecycle functions
-- STATUS: REVIEW DRAFT. Not in the CI migration bundle and not applied to Supabase.
-- Depends on v4 schema, payment_order_attempts and pfa_payment_runtime grants.
-- These functions use the caller's restricted pfa_payment_runtime privileges.
-- No SECURITY DEFINER escalation: all underlying table access remains RLS/column-grant checked.

begin;

create or replace function private.pfa_claim_razorpay_order_attempt(
  p_request_type text,
  p_request_id uuid,
  p_idempotency_key_hash bytea,
  p_minimum_online_amount_paise bigint
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_amount bigint;
  v_currency text;
  v_attempt record;
  v_payment_id uuid;
  v_attempt_id uuid;
  v_receipt text;
begin
  if p_request_type is null or p_request_type not in ('sponsor_day','flexible_donation')
     or p_request_id is null
     or p_idempotency_key_hash is null
     or pg_catalog.octet_length(p_idempotency_key_hash) <> 32
     or p_minimum_online_amount_paise is null
     or p_minimum_online_amount_paise < 100 then
    return pg_catalog.jsonb_build_object('action','invalid_idempotency_key');
  end if;

  -- Parent is always the first lock in the payment lifecycle.
  if p_request_type = 'sponsor_day' then
    select r.amount_paise, r.currency
      into v_amount, v_currency
      from public.sponsor_day_requests r
     where r.id = p_request_id
     for update;
  else
    select r.amount_paise, r.currency
      into v_amount, v_currency
      from public.flexible_donation_requests r
     where r.id = p_request_id
     for update;
  end if;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;
  if v_currency <> 'INR' or v_amount < p_minimum_online_amount_paise then
    return pg_catalog.jsonb_build_object('action','ineligible_amount');
  end if;

  -- Same key is idempotent only for the same request identity.
  select a.id,a.request_type,a.request_id,a.payment_transaction_id,
         a.amount_paise,a.currency,a.provider_receipt,a.provider_order_id,a.state
    into v_attempt
    from public.payment_order_attempts a
   where a.idempotency_key_hash = p_idempotency_key_hash
   for update;
  if found then
    if v_attempt.request_type <> p_request_type or v_attempt.request_id <> p_request_id then
      return pg_catalog.jsonb_build_object('action','conflict');
    end if;
    if v_attempt.state = 'completed' then
      return pg_catalog.jsonb_build_object('action','already_completed','attemptId',v_attempt.id);
    elsif v_attempt.state = 'created' and v_attempt.provider_order_id is not null then
      return pg_catalog.jsonb_build_object(
        'action','reuse_order','attemptId',v_attempt.id,
        'paymentTransactionId',v_attempt.payment_transaction_id,
        'orderId',v_attempt.provider_order_id,
        'amountPaise',v_attempt.amount_paise,'currency',v_attempt.currency);
    else
      return pg_catalog.jsonb_build_object(
        'action','reconcile_or_wait','attemptId',v_attempt.id,
        'requestType',v_attempt.request_type,'requestId',v_attempt.request_id,
        'paymentTransactionId',v_attempt.payment_transaction_id,
        'receipt',v_attempt.provider_receipt,'amountPaise',v_attempt.amount_paise,
        'currency',v_attempt.currency,'state',v_attempt.state);
    end if;
  end if;

  -- A different key cannot create a second active attempt for this request.
  select a.id,a.request_type,a.request_id,a.payment_transaction_id,
         a.amount_paise,a.currency,a.provider_receipt,a.provider_order_id,a.state
    into v_attempt
    from public.payment_order_attempts a
   where a.request_type = p_request_type and a.request_id = p_request_id
     and a.state in ('creating','created','reconciliation_required')
   limit 1
   for update;
  if found then
    -- The original key was checked above. Any active attempt found here
    -- therefore belongs to a different key, including an already-created
    -- provider order. Only the original key may reuse that order.
    return pg_catalog.jsonb_build_object('action','conflict');
  end if;

  v_receipt := 'pfa_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-','');

  if p_request_type = 'sponsor_day' then
    insert into public.payment_transactions
      (sponsor_day_request_id,gateway,amount_paise,currency,status,payment_method)
    values (p_request_id,'razorpay',v_amount,v_currency,'created','online')
    returning id into v_payment_id;
  else
    insert into public.payment_transactions
      (flexible_donation_request_id,gateway,amount_paise,currency,status,payment_method)
    values (p_request_id,'razorpay',v_amount,v_currency,'created','online')
    returning id into v_payment_id;
  end if;

  insert into public.payment_order_attempts
    (request_type,request_id,idempotency_key_hash,payment_transaction_id,
     amount_paise,currency,provider_receipt,state)
  values
    (p_request_type,p_request_id,p_idempotency_key_hash,v_payment_id,
     v_amount,v_currency,v_receipt,'creating')
  returning id into v_attempt_id;

  return pg_catalog.jsonb_build_object(
    'action','claimed','attemptId',v_attempt_id,
    'requestType',p_request_type,'requestId',p_request_id,
    'paymentTransactionId',v_payment_id,'receipt',v_receipt,
    'amountPaise',v_amount,'currency',v_currency,'state','creating');
end;
$fn$;

create or replace function private.pfa_attach_razorpay_order(
  p_attempt_id uuid,
  p_order_id text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_initial record;
  v_attempt record;
  v_payment_id uuid;
begin
  if p_attempt_id is null or p_order_id is null
     or p_order_id !~ '^order_[A-Za-z0-9]+$' then
    raise exception 'Invalid provider-order attachment arguments';
  end if;

  select a.request_type,a.request_id,a.payment_transaction_id
    into v_initial
    from public.payment_order_attempts a where a.id=p_attempt_id;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  if v_initial.request_type='sponsor_day' then
    perform 1 from public.sponsor_day_requests r where r.id=v_initial.request_id for update;
  else
    perform 1 from public.flexible_donation_requests r where r.id=v_initial.request_id for update;
  end if;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  select p.id into v_payment_id from public.payment_transactions p
   where p.id=v_initial.payment_transaction_id for update;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  select a.id,a.request_type,a.request_id,a.payment_transaction_id,
         a.amount_paise,a.currency,a.provider_receipt,a.provider_order_id,a.state
    into v_attempt from public.payment_order_attempts a
   where a.id=p_attempt_id for update;
  if not found
     or v_attempt.payment_transaction_id is distinct from v_payment_id
     or v_attempt.request_type is distinct from v_initial.request_type
     or v_attempt.request_id is distinct from v_initial.request_id then
    return pg_catalog.jsonb_build_object('action','conflict');
  end if;

  if v_attempt.state='completed' then
    if v_attempt.provider_order_id=p_order_id then
      return pg_catalog.jsonb_build_object('action','already_completed','orderId',p_order_id);
    end if;
    return pg_catalog.jsonb_build_object('action','conflict');
  end if;
  if v_attempt.provider_order_id is not null then
    if v_attempt.provider_order_id=p_order_id and v_attempt.state='created' then
      return pg_catalog.jsonb_build_object('action','order_ready','orderId',p_order_id);
    end if;
    return pg_catalog.jsonb_build_object('action','conflict');
  end if;
  if v_attempt.state not in ('creating','reconciliation_required') then
    return pg_catalog.jsonb_build_object('action','invalid_state');
  end if;

  update public.payment_order_attempts
     set provider_order_id=p_order_id,state='created',
         last_error_code=null,reconciled_at=pg_catalog.now(),updated_at=pg_catalog.now()
   where id=p_attempt_id;

  -- Persist the provider order on the authoritative payment ledger. The
  -- matching payment row was locked above; this is only an order/status
  -- update, never a change to donor identity or financial terms.
  update public.payment_transactions
     set gateway_order_id=p_order_id,status='pending'
   where id=v_payment_id;

  return pg_catalog.jsonb_build_object('action','order_ready','orderId',p_order_id);
end;
$fn$;

create or replace function private.pfa_mark_razorpay_order_reconciliation_required(
  p_attempt_id uuid,
  p_error_code text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $fn$
declare
  v_initial record;
  v_attempt record;
begin
  if p_attempt_id is null or p_error_code is null
     or p_error_code !~ '^[a-z0-9_]{1,80}$' then
    raise exception 'Invalid order-reconciliation arguments';
  end if;
  select a.request_type,a.request_id,a.payment_transaction_id
    into v_initial from public.payment_order_attempts a where a.id=p_attempt_id;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  if v_initial.request_type='sponsor_day' then
    perform 1 from public.sponsor_day_requests r where r.id=v_initial.request_id for update;
  else
    perform 1 from public.flexible_donation_requests r where r.id=v_initial.request_id for update;
  end if;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  perform 1 from public.payment_transactions p
   where p.id=v_initial.payment_transaction_id for update;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;

  select a.id,a.request_type,a.request_id,a.payment_transaction_id,
         a.amount_paise,a.currency,a.provider_receipt,a.provider_order_id,a.state
    into v_attempt from public.payment_order_attempts a
   where a.id=p_attempt_id for update;
  if not found then return pg_catalog.jsonb_build_object('action','not_found'); end if;
  if v_attempt.state='reconciliation_required' then
    return pg_catalog.jsonb_build_object('action','unchanged');
  end if;
  -- A concurrent recovery request may have observed "creating" before the
  -- provider call completed. Never demote an attached provider order after
  -- the first request has persisted it; the next same-key replay must reuse it.
  if v_attempt.state='created' and v_attempt.provider_order_id is not null then
    return pg_catalog.jsonb_build_object('action','unchanged');
  end if;
  if v_attempt.state not in ('creating','created') then
    return pg_catalog.jsonb_build_object('action','not_found');
  end if;
  update public.payment_order_attempts
     set state='reconciliation_required',last_error_code=p_error_code,
         reconciled_at=null,updated_at=pg_catalog.now()
   where id=p_attempt_id;

  -- An uncertain provider create must not remain represented as an ordinary
  -- unpaid/created payment. Preserve terminal or already verified states.
  update public.payment_transactions
     set status='verification_required'
   where id=v_attempt.payment_transaction_id
     and status in ('created','pending');

  return pg_catalog.jsonb_build_object('action','marked');
end;
$fn$;

revoke all on function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  from public,anon,authenticated;
revoke all on function private.pfa_attach_razorpay_order(uuid,text)
  from public,anon,authenticated;
revoke all on function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  from public,anon,authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)
  to pfa_payment_runtime;
grant execute on function private.pfa_attach_razorpay_order(uuid,text)
  to pfa_payment_runtime;
grant execute on function private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)
  to pfa_payment_runtime;

commit;

-- STOP: review trigger interactions, RLS column privileges, pgcrypto UUID
-- generation, lock order and all return actions in disposable PostgreSQL 17.
-- This file is a candidate only; no live project has been changed.
