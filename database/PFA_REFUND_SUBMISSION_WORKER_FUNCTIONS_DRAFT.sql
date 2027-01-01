-- PFA Little Bowl — isolated refund worker function boundary
-- STATUS: REVIEW DRAFT ONLY. CI fixture only; never apply to live PFA without approval.
-- The worker API identity can execute claim/outcome functions and has no table access.
begin;

create role pfa_refund_worker_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant pfa_refund_worker_function_owner to postgres;
create role pfa_refund_worker_api
  nologin nosuperuser nocreatedb noreplication nobypassrls;

grant usage, create on schema private to pfa_refund_worker_function_owner;
grant usage on schema public to pfa_refund_worker_function_owner;
grant usage on schema private to pfa_refund_worker_api;

grant select (id) on public.sponsor_day_requests to pfa_refund_worker_function_owner;
grant update (id) on public.sponsor_day_requests to pfa_refund_worker_function_owner;
grant select (id) on public.flexible_donation_requests to pfa_refund_worker_function_owner;
grant update (id) on public.flexible_donation_requests to pfa_refund_worker_function_owner;
grant select (
  id, sponsor_day_request_id, flexible_donation_request_id, gateway,
  gateway_payment_id, amount_paise, currency, status
) on public.payment_transactions to pfa_refund_worker_function_owner;
grant update (id) on public.payment_transactions to pfa_refund_worker_function_owner;
grant select (
  id, payment_transaction_id, amount_paise, currency, refund_method, status,
  provider_refund_id, provider_idempotency_key, requested_at
) on public.payment_refund_requests to pfa_refund_worker_function_owner;
grant update (
  status, provider_refund_id, provider_status, provider_failure_code, updated_at
) on public.payment_refund_requests to pfa_refund_worker_function_owner;
grant insert on public.payment_refund_events to pfa_refund_worker_function_owner;

drop policy if exists pfa_refund_worker_owner_sponsor_select on public.sponsor_day_requests;
create policy pfa_refund_worker_owner_sponsor_select on public.sponsor_day_requests
  for select to pfa_refund_worker_function_owner using (true);
drop policy if exists pfa_refund_worker_owner_sponsor_lock on public.sponsor_day_requests;
create policy pfa_refund_worker_owner_sponsor_lock on public.sponsor_day_requests
  for update to pfa_refund_worker_function_owner using (true) with check (true);
drop policy if exists pfa_refund_worker_owner_flexible_select on public.flexible_donation_requests;
create policy pfa_refund_worker_owner_flexible_select on public.flexible_donation_requests
  for select to pfa_refund_worker_function_owner using (true);
drop policy if exists pfa_refund_worker_owner_flexible_lock on public.flexible_donation_requests;
create policy pfa_refund_worker_owner_flexible_lock on public.flexible_donation_requests
  for update to pfa_refund_worker_function_owner using (true) with check (true);
drop policy if exists pfa_refund_worker_owner_payment_select on public.payment_transactions;
create policy pfa_refund_worker_owner_payment_select on public.payment_transactions
  for select to pfa_refund_worker_function_owner using (true);
drop policy if exists pfa_refund_worker_owner_payment_lock on public.payment_transactions;
create policy pfa_refund_worker_owner_payment_lock on public.payment_transactions
  for update to pfa_refund_worker_function_owner using (true) with check (true);
drop policy if exists pfa_refund_worker_owner_refund_select on public.payment_refund_requests;
create policy pfa_refund_worker_owner_refund_select on public.payment_refund_requests
  for select to pfa_refund_worker_function_owner using (true);
drop policy if exists pfa_refund_worker_owner_refund_update on public.payment_refund_requests;
create policy pfa_refund_worker_owner_refund_update on public.payment_refund_requests
  for update to pfa_refund_worker_function_owner using (true) with check (true);
drop policy if exists pfa_refund_worker_owner_event_insert on public.payment_refund_events;
create policy pfa_refund_worker_owner_event_insert on public.payment_refund_events
  for insert to pfa_refund_worker_function_owner with check (true);

-- Claim function was created by the preceding draft. Move its execution boundary
-- from the general payment runtime to the dedicated refund worker API.
alter function private.pfa_claim_refund_submission()
  owner to pfa_refund_worker_function_owner;
revoke all on function private.pfa_claim_refund_submission()
  from public, anon, authenticated, pfa_payment_runtime;
grant execute on function private.pfa_claim_refund_submission()
  to pfa_refund_worker_api;

create or replace function private.pfa_record_refund_submission_outcome(
  p_refund_request_id uuid,
  p_payment_transaction_id uuid,
  p_provider_payment_id text,
  p_amount_paise bigint,
  p_currency text,
  p_outcome_kind text,
  p_provider_refund_id text,
  p_provider_status text,
  p_failure_code text
)
returns table (status text, event_type text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment record;
  v_refund record;
  v_request_id uuid;
  v_request_kind text;
  v_next_status text;
  v_event_type text;
  v_safe_failure_code text;
begin
  if p_refund_request_id is null or p_payment_transaction_id is null
     or p_provider_payment_id is null or p_amount_paise is null
     or p_amount_paise <= 0 or p_currency is distinct from 'INR'
     or p_outcome_kind is null
     or p_outcome_kind not in ('provider_response', 'unknown')
     or (p_outcome_kind = 'provider_response' and p_provider_status is null)
     or (p_provider_refund_id is not null and p_provider_refund_id !~ '^rfnd_[A-Za-z0-9]+$')
     or (p_provider_status is not null and p_provider_status not in ('pending','processed','failed','unknown'))
     or (p_failure_code is not null and p_failure_code !~ '^[A-Za-z0-9_.-]{1,64}$') then
    raise exception 'Invalid refund submission outcome';
  end if;

  select coalesce(p.sponsor_day_request_id, p.flexible_donation_request_id),
         case when p.sponsor_day_request_id is not null then 'sponsor'
              when p.flexible_donation_request_id is not null then 'flexible'
              else null end
    into v_request_id, v_request_kind
    from public.payment_transactions p
   where p.id = p_payment_transaction_id;
  if v_request_id is null or v_request_kind is null then
    raise exception 'Refund parent mapping unavailable';
  end if;

  if v_request_kind = 'sponsor' then
    perform 1 from public.sponsor_day_requests where id = v_request_id for update;
  else
    perform 1 from public.flexible_donation_requests where id = v_request_id for update;
  end if;
  if not found then raise exception 'Refund parent record unavailable'; end if;

  select p.id, p.gateway_payment_id, p.amount_paise, p.currency
    into v_payment
    from public.payment_transactions p
   where p.id = p_payment_transaction_id and p.gateway = 'razorpay'
   for update;
  if not found or v_payment.gateway_payment_id is distinct from p_provider_payment_id
     or v_payment.amount_paise <> p_amount_paise
     or v_payment.currency <> p_currency then
    raise exception 'Refund payment ledger changed during provider submission';
  end if;

  select r.id, r.status, r.refund_method, r.amount_paise, r.currency, r.provider_refund_id
    into v_refund
    from public.payment_refund_requests r
   where r.id = p_refund_request_id
     and r.payment_transaction_id = p_payment_transaction_id
   for update;
  if not found or v_refund.status <> 'processing'
     or v_refund.refund_method <> 'gateway'
     or v_refund.amount_paise <> p_amount_paise
     or v_refund.currency <> p_currency
     or (v_refund.provider_refund_id is not null
         and v_refund.provider_refund_id is distinct from p_provider_refund_id) then
    raise exception 'Refund request changed during provider submission';
  end if;

  v_safe_failure_code := p_failure_code;
  v_next_status := case
    when p_outcome_kind = 'provider_response' and p_provider_status <> 'failed'
      then 'provider_pending'
    else 'manual_review' end;
  v_event_type := case
    when p_outcome_kind = 'unknown' then 'outcome_unknown'
    when p_provider_status = 'failed' then 'provider_failed'
    else 'provider_submitted' end;

  update public.payment_refund_requests
     set status = v_next_status,
         provider_refund_id = coalesce(provider_refund_id, p_provider_refund_id),
         provider_status = coalesce(p_provider_status, 'unknown'),
         provider_failure_code = v_safe_failure_code,
         updated_at = now()
   where id = p_refund_request_id;

  insert into public.payment_refund_events
    (refund_request_id, event_type, previous_status, new_status,
     evidence_reference, metadata_redacted)
  values
    (p_refund_request_id, v_event_type, 'processing', v_next_status,
     case when p_provider_refund_id is not null
       then 'razorpay_refund:' || p_provider_refund_id
       else 'razorpay_submission_outcome_unknown' end,
     jsonb_build_object(
       'provider_status', coalesce(p_provider_status, 'unknown'),
       'provider_refund_id', p_provider_refund_id,
       'failure_code', v_safe_failure_code
     ));

  -- Deliberately does not update payment_transactions.status. Only the signed
  -- refund webhook/reconciliation evidence can finalise a payment as refunded.
  return query select v_next_status, v_event_type;
end;
$$;

alter function private.pfa_record_refund_submission_outcome(
  uuid, uuid, text, bigint, text, text, text, text, text
) owner to pfa_refund_worker_function_owner;
revoke all on function private.pfa_record_refund_submission_outcome(
  uuid, uuid, text, bigint, text, text, text, text, text
) from public, anon, authenticated, pfa_payment_runtime;
grant execute on function private.pfa_record_refund_submission_outcome(
  uuid, uuid, text, bigint, text, text, text, text, text
) to pfa_refund_worker_api;

commit;
