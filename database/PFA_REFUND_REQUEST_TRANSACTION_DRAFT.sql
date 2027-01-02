-- PFA Little Bowl — trusted full-refund request transaction
-- STATUS: REVIEW DRAFT. Requires refund ledger foundation + v4 schema.
-- No provider call is made here. The function only records an eligible request.
begin;

create or replace function private.pfa_request_full_refund(
  p_payment_transaction_id uuid,
  p_request_key_hash text
)
returns table (
  refund_request_id uuid,
  refund_status text,
  refund_amount_paise bigint,
  refund_method text,
  created_now boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_initial record;
  v_payment public.payment_transactions%rowtype;
  v_refund public.payment_refund_requests%rowtype;
  v_existing boolean := false;
  v_request_id uuid;
  v_method text;
begin
  if p_payment_transaction_id is null then
    raise exception 'Payment reference is required';
  end if;
  if p_request_key_hash is null or length(p_request_key_hash) < 32
     or length(p_request_key_hash) > 128 then
    raise exception 'A valid idempotency key hash is required';
  end if;

  -- Discover the parent reference without locking; then always lock parent
  -- request before payment, matching the payment/webhook lock order.
  select p.sponsor_day_request_id, p.flexible_donation_request_id
    into v_initial
    from public.payment_transactions p
   where p.id = p_payment_transaction_id;
  if not found then raise exception 'Payment not found'; end if;

  if v_initial.sponsor_day_request_id is not null then
    perform 1 from public.sponsor_day_requests r
     where r.id = v_initial.sponsor_day_request_id for update;
  else
    perform 1 from public.flexible_donation_requests r
     where r.id = v_initial.flexible_donation_request_id for update;
  end if;

  select * into v_payment
    from public.payment_transactions p
   where p.id = p_payment_transaction_id
   for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_payment.sponsor_day_request_id is distinct from v_initial.sponsor_day_request_id
     or v_payment.flexible_donation_request_id is distinct from v_initial.flexible_donation_request_id then
    raise exception 'Payment request reference changed; retry with current payment state';
  end if;
  if v_payment.status <> 'verified_paid' then
    raise exception 'Only a verified paid transaction can be refunded';
  end if;

  v_method := case when v_payment.payment_method = 'online'
                   then 'gateway' else 'offline_manual' end;

  select * into v_refund
    from public.payment_refund_requests r
   where r.payment_transaction_id = p_payment_transaction_id;
  if found then
    if v_refund.request_key_hash <> p_request_key_hash then
      raise exception 'A refund request already exists for this payment';
    end if;
    v_existing := true;
  else
    insert into public.payment_refund_requests
      (payment_transaction_id, request_key_hash, amount_paise, currency,
       refund_method, status, provider_idempotency_key)
    values
      (p_payment_transaction_id, p_request_key_hash, v_payment.amount_paise,
       v_payment.currency, v_method, 'requested',
       case when v_method = 'gateway' then 'pfa_refund_' || gen_random_uuid()::text else null end)
    returning * into v_refund;

    insert into public.payment_refund_events
      (refund_request_id, event_type, previous_status, new_status,
       evidence_reference, metadata_redacted)
    values
      (v_refund.id, 'requested', null, 'requested',
       'donor_request_received', jsonb_build_object('refund_type','full'));

    insert into public.admin_audit_log
      (actor_user_id, action, entity_type, entity_id, before_snapshot, after_snapshot)
    values
      (null, 'payment_refund.requested', 'payment_refund_request',
       v_refund.id, null,
       jsonb_build_object('payment_transaction_id', p_payment_transaction_id,
                          'amount_paise', v_payment.amount_paise,
                          'currency', v_payment.currency,
                          'refund_method', v_method,
                          'status', 'requested'));
  end if;

  return query select v_refund.id, v_refund.status, v_refund.amount_paise,
                      v_refund.refund_method, not v_existing;
end;
$$;

revoke all on function private.pfa_request_full_refund(uuid, text)
  from public, anon, authenticated, pfa_payment_runtime;
-- Deliberately do not grant the inner payment-ID function to the runtime role.
-- The only callable donor entry point is the request-bound capability function
-- below; it resolves the opaque bearer to one verified payment before calling
-- this inner transaction as its SECURITY DEFINER owner.

commit;


-- Public donor bearer-code entry point. The bearer itself is never persisted.
-- It resolves one request-bound capability to exactly one verified payment,
-- then delegates to the existing lock-safe full-refund transaction above.
begin;

create or replace function private.pfa_request_full_refund_by_capability(
  p_capability_hash text,
  p_request_key_hash text
)
returns table (
  refund_request_id uuid,
  refund_status text,
  refund_amount_paise bigint,
  refund_method text,
  created_now boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capability record;
  v_payment_id uuid;
  v_paid_count integer;
begin
  if p_capability_hash is null or p_capability_hash !~ '^[0-9a-f]{64}$'
     or p_request_key_hash is null or p_request_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'PFA01', message = 'Refund request unavailable';
  end if;

  select c.request_type, c.request_id
    into v_capability
    from private.pfa_donor_refund_capabilities c
   where c.capability_hash = p_capability_hash
   for share;
  if not found then
    raise exception using errcode = 'PFA01', message = 'Refund request unavailable';
  end if;

  -- Serialize against payment settlement by taking the donation parent lock
  -- before counting verified payments, matching the established lock order.
  if v_capability.request_type = 'sponsor_day' then
    perform 1 from public.sponsor_day_requests r
     where r.id = v_capability.request_id for update;
  elsif v_capability.request_type = 'flexible_donation' then
    perform 1 from public.flexible_donation_requests r
     where r.id = v_capability.request_id for update;
  else
    raise exception using errcode = 'PFA01', message = 'Refund request unavailable';
  end if;
  if not found then
    raise exception using errcode = 'PFA01', message = 'Refund request unavailable';
  end if;

  select count(*)::integer
    into v_paid_count
    from public.payment_transactions p
   where p.status = 'verified_paid'
     and (
       (v_capability.request_type = 'sponsor_day'
        and p.sponsor_day_request_id = v_capability.request_id)
       or
       (v_capability.request_type = 'flexible_donation'
        and p.flexible_donation_request_id = v_capability.request_id)
     );
  if v_paid_count <> 1 then
    raise exception using errcode = 'PFA01', message = 'Refund request unavailable';
  end if;

  select p.id into v_payment_id
    from public.payment_transactions p
   where p.status = 'verified_paid'
     and (
       (v_capability.request_type = 'sponsor_day'
        and p.sponsor_day_request_id = v_capability.request_id)
       or
       (v_capability.request_type = 'flexible_donation'
        and p.flexible_donation_request_id = v_capability.request_id)
     );

  return query
    select * from private.pfa_request_full_refund(v_payment_id, p_request_key_hash);
end;
$$;

revoke all on function private.pfa_request_full_refund_by_capability(text, text)
  from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_request_full_refund_by_capability(text, text)
  to pfa_payment_runtime;

commit;
