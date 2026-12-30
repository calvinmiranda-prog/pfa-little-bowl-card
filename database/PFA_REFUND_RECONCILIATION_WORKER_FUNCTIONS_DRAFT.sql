-- PFA Little Bowl — isolated refund reconciliation worker API
-- STATUS: REVIEW DRAFT ONLY. Disposable PostgreSQL CI only; NOT applied to Supabase.
-- The worker API can execute two fixed functions and has no direct table access.
begin;

create role pfa_refund_reconcile_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role pfa_refund_reconcile_worker_api
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage, create on schema private to pfa_refund_reconcile_function_owner;
grant usage on schema public to pfa_refund_reconcile_function_owner;
grant usage on schema private to pfa_refund_reconcile_worker_api;

grant select (id, sponsor_day_request_id, flexible_donation_request_id,
              gateway, gateway_payment_id, amount_paise, currency, status)
  on public.payment_transactions to pfa_refund_reconcile_function_owner;
grant select (id, sponsor_day_request_id, status, payment_method)
  on public.payment_transactions to pfa_refund_reconcile_function_owner;
grant update (id, status) on public.payment_transactions
  to pfa_refund_reconcile_function_owner;
grant select (id, amount_paise, currency) on public.sponsor_day_requests
  to pfa_refund_reconcile_function_owner;
grant update (id, payment_status) on public.sponsor_day_requests
  to pfa_refund_reconcile_function_owner;
grant select (id) on public.flexible_donation_requests
  to pfa_refund_reconcile_function_owner;
grant update (id) on public.flexible_donation_requests
  to pfa_refund_reconcile_function_owner;
-- Durable lease and fencing token prevent concurrent reconciliation workers
-- from processing the same refund and reject stale provider responses.
alter table public.payment_refund_requests
  add column if not exists reconciliation_claimed_at timestamptz,
  add column if not exists reconciliation_claim_token uuid;

grant select (id, payment_transaction_id, amount_paise, currency,
              refund_method, status, provider_refund_id, requested_at,
              completed_at, completion_evidence_ref,
              reconciliation_claimed_at, reconciliation_claim_token)
  on public.payment_refund_requests to pfa_refund_reconcile_function_owner;
grant update (id, status, provider_refund_id, provider_status,
              provider_failure_code, completed_at, completion_evidence_ref, updated_at,
              reconciliation_claimed_at, reconciliation_claim_token)
  on public.payment_refund_requests to pfa_refund_reconcile_function_owner;
grant insert on public.payment_refund_events
  to pfa_refund_reconcile_function_owner;

drop policy if exists pfa_refund_reconcile_payment_select on public.payment_transactions;
create policy pfa_refund_reconcile_payment_select on public.payment_transactions
  for select to pfa_refund_reconcile_function_owner using (true);
drop policy if exists pfa_refund_reconcile_payment_update on public.payment_transactions;
create policy pfa_refund_reconcile_payment_update on public.payment_transactions
  for update to pfa_refund_reconcile_function_owner using (true) with check (true);
drop policy if exists pfa_refund_reconcile_sponsor_update on public.sponsor_day_requests;
create policy pfa_refund_reconcile_sponsor_update on public.sponsor_day_requests
  for update to pfa_refund_reconcile_function_owner using (true) with check (true);
drop policy if exists pfa_refund_reconcile_sponsor_select on public.sponsor_day_requests;
create policy pfa_refund_reconcile_sponsor_select on public.sponsor_day_requests
  for select to pfa_refund_reconcile_function_owner using (true);
drop policy if exists pfa_refund_reconcile_flexible_update on public.flexible_donation_requests;
create policy pfa_refund_reconcile_flexible_update on public.flexible_donation_requests
  for update to pfa_refund_reconcile_function_owner using (true) with check (true);
drop policy if exists pfa_refund_reconcile_flexible_select on public.flexible_donation_requests;
create policy pfa_refund_reconcile_flexible_select on public.flexible_donation_requests
  for select to pfa_refund_reconcile_function_owner using (true);
drop policy if exists pfa_refund_reconcile_refund_select on public.payment_refund_requests;
create policy pfa_refund_reconcile_refund_select on public.payment_refund_requests
  for select to pfa_refund_reconcile_function_owner using (true);
drop policy if exists pfa_refund_reconcile_refund_update on public.payment_refund_requests;
create policy pfa_refund_reconcile_refund_update on public.payment_refund_requests
  for update to pfa_refund_reconcile_function_owner using (true) with check (true);
drop policy if exists pfa_refund_reconcile_event_insert on public.payment_refund_events;
create policy pfa_refund_reconcile_event_insert on public.payment_refund_events
  for insert to pfa_refund_reconcile_function_owner with check (true);

create or replace function private.pfa_claim_refunds_for_reconciliation(p_batch_size integer)
returns table (
  refund_request_id uuid,
  payment_transaction_id uuid,
  amount_paise bigint,
  currency text,
  refund_status text,
  provider_refund_id text,
  provider_payment_id text,
  claim_token uuid
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_batch_size is null or p_batch_size < 1 or p_batch_size > 100 then
    raise exception 'Invalid refund reconciliation batch size';
  end if;

  return query
  with eligible as (
    select r.id
      from public.payment_refund_requests r
      join public.payment_transactions p on p.id = r.payment_transaction_id
     where r.refund_method = 'gateway'
       and r.status in ('provider_pending','manual_review')
       and p.gateway = 'razorpay'
       and p.gateway_payment_id is not null
       and (r.reconciliation_claimed_at is null
         or r.reconciliation_claimed_at < clock_timestamp() - interval '15 minutes')
     order by r.requested_at, r.id
     limit p_batch_size
     for update of r skip locked
  ), claimed as (
    update public.payment_refund_requests r
       set reconciliation_claimed_at = clock_timestamp(),
           reconciliation_claim_token = gen_random_uuid(),
           updated_at = clock_timestamp()
      from eligible e
     where r.id = e.id
    returning r.id, r.payment_transaction_id, r.amount_paise, r.currency,
              r.status, r.provider_refund_id, r.reconciliation_claim_token
  )
  select c.id, c.payment_transaction_id, c.amount_paise, c.currency,
         c.status, c.provider_refund_id, p.gateway_payment_id,
         c.reconciliation_claim_token
    from claimed c
    join public.payment_transactions p on p.id = c.payment_transaction_id;
end;
$$;

create or replace function private.pfa_record_refund_reconciliation(
  p_refund_request_id uuid,
  p_payment_transaction_id uuid,
  p_provider_payment_id text,
  p_amount_paise bigint,
  p_currency text,
  p_provider_refund_id text,
  p_provider_status text,
  p_claim_token uuid,
  p_failure_code text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_initial record;
  v_payment record;
  v_refund record;
  v_parent_id uuid;
  v_next_status text;
  v_event_type text;
  v_safe_failure_code text;
begin
  if p_refund_request_id is null or p_payment_transaction_id is null
     or p_provider_payment_id is null or p_provider_payment_id !~ '^pay_[A-Za-z0-9]+$'
     or p_amount_paise is null or p_amount_paise <= 0
     or p_currency is distinct from 'INR'
     or p_provider_refund_id is null or p_provider_refund_id !~ '^rfnd_[A-Za-z0-9]+$'
     or p_claim_token is null
     or p_provider_status is null or p_provider_status not in ('pending','processed','failed')
     or (p_failure_code is not null and p_failure_code !~ '^[A-Za-z0-9_.-]{1,64}$') then
    raise exception 'Invalid refund reconciliation evidence';
  end if;

  select p.id, p.sponsor_day_request_id, p.flexible_donation_request_id
    into v_initial
    from public.payment_transactions p
   where p.id = p_payment_transaction_id;
  if not found or (v_initial.sponsor_day_request_id is null) =
                  (v_initial.flexible_donation_request_id is null) then
    raise exception 'Refund parent mapping unavailable';
  end if;

  v_parent_id := coalesce(v_initial.sponsor_day_request_id,
                          v_initial.flexible_donation_request_id);
  if v_initial.sponsor_day_request_id is not null then
    perform 1 from public.sponsor_day_requests where id = v_parent_id for update;
  else
    perform 1 from public.flexible_donation_requests where id = v_parent_id for update;
  end if;
  if not found then raise exception 'Refund parent record unavailable'; end if;

  select p.id, p.sponsor_day_request_id, p.flexible_donation_request_id,
         p.gateway, p.gateway_payment_id, p.amount_paise, p.currency, p.status
    into v_payment
    from public.payment_transactions p
   where p.id = p_payment_transaction_id
   for update;
  if not found or v_payment.gateway is distinct from 'razorpay'
     or v_payment.gateway_payment_id is distinct from p_provider_payment_id
     or v_payment.amount_paise <> p_amount_paise
     or v_payment.currency <> p_currency
     or v_payment.sponsor_day_request_id is distinct from v_initial.sponsor_day_request_id
     or v_payment.flexible_donation_request_id is distinct from v_initial.flexible_donation_request_id
     or v_payment.status not in ('verified_paid','refunded') then
    raise exception 'Refund payment ledger no longer matches reconciliation evidence';
  end if;

  select r.id, r.status, r.amount_paise, r.currency, r.refund_method,
         r.provider_refund_id
    into v_refund
    from public.payment_refund_requests r
   where r.id = p_refund_request_id
     and r.payment_transaction_id = p_payment_transaction_id
     and r.reconciliation_claim_token = p_claim_token
     and r.reconciliation_claimed_at >= clock_timestamp() - interval '15 minutes'
   for update;
  if not found or v_refund.refund_method <> 'gateway'
     or v_refund.status not in ('provider_pending','manual_review')
     or v_refund.amount_paise <> p_amount_paise
     or v_refund.currency <> p_currency
     or (v_refund.provider_refund_id is not null
         and v_refund.provider_refund_id is distinct from p_provider_refund_id) then
    raise exception 'Provider refund does not match authorised PFA refund request';
  end if;

  v_safe_failure_code := case when p_provider_status = 'failed' then p_failure_code else null end;
  v_next_status := case
    when p_provider_status = 'processed' then 'succeeded'
    when p_provider_status = 'pending' and v_refund.status = 'provider_pending' then 'provider_pending'
    else 'manual_review' end;
  v_event_type := case
    when p_provider_status = 'processed' then 'provider_succeeded'
    when p_provider_status = 'failed' then 'provider_failed'
    else 'reconciled' end;

  update public.payment_refund_requests
     set status = v_next_status,
         provider_refund_id = p_provider_refund_id,
         provider_status = p_provider_status,
         provider_failure_code = v_safe_failure_code,
         completed_at = case when v_next_status = 'succeeded' then now() else completed_at end,
         completion_evidence_ref = case when v_next_status = 'succeeded'
           then 'razorpay_reconciliation:' || p_provider_refund_id else completion_evidence_ref end,
         reconciliation_claimed_at = null,
         reconciliation_claim_token = null,
         updated_at = now()
   where id = p_refund_request_id;

  insert into public.payment_refund_events
    (refund_request_id, event_type, previous_status, new_status,
     evidence_reference, metadata_redacted)
  values
    (p_refund_request_id, v_event_type, v_refund.status, v_next_status,
     'razorpay_reconciliation:' || p_provider_refund_id,
     pg_catalog.jsonb_build_object(
       'provider_refund_id', p_provider_refund_id,
       'provider_status', p_provider_status,
       'amount_paise', p_amount_paise,
       'currency', p_currency,
       'failure_code', v_safe_failure_code
     ));

  if v_next_status = 'succeeded' and v_payment.status <> 'refunded' then
    update public.payment_transactions set status = 'refunded'
     where id = p_payment_transaction_id;
  end if;
  return v_next_status;
end;
$$;

-- Fenced deferral: move unresolved provider lookups out of the next polling window.
create or replace function private.pfa_defer_refund_reconciliation(
  p_refund_request_id uuid, p_claim_token uuid,
  p_retry_after_seconds integer, p_reason_code text
) returns boolean
language plpgsql security definer set search_path = ''
as $defer$
declare
  v_updated integer;
begin
  if p_refund_request_id is null or p_claim_token is null
     or p_retry_after_seconds is null or p_retry_after_seconds < 60
     or p_retry_after_seconds > 86400
     or p_reason_code is null or length(p_reason_code) > 64
     or p_reason_code !~ '^[a-z0-9_]+$' then
    raise exception 'Invalid refund reconciliation deferral';
  end if;
  update public.payment_refund_requests
     set reconciliation_claimed_at = clock_timestamp() - interval '15 minutes'
           + make_interval(secs => p_retry_after_seconds),
         reconciliation_claim_token = null,
         updated_at = clock_timestamp()
   where id = p_refund_request_id
     and reconciliation_claim_token = p_claim_token
     and reconciliation_claimed_at >= clock_timestamp() - interval '15 minutes'
     and refund_method = 'gateway'
     and status in ('provider_pending','manual_review');
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$defer$;

alter function private.pfa_claim_refunds_for_reconciliation(integer)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  owner to pfa_refund_reconcile_function_owner;

revoke all on function private.pfa_claim_refunds_for_reconciliation(integer)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
grant execute on function private.pfa_claim_refunds_for_reconciliation(integer)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  to pfa_refund_reconcile_worker_api;

commit;
 then
    raise exception 'Invalid refund reconciliation deferral';
  end if;
  update public.payment_refund_requests
     set reconciliation_claimed_at = clock_timestamp() - interval '15 minutes'
           + make_interval(secs => p_retry_after_seconds),
         reconciliation_claim_token = null,
         updated_at = clock_timestamp()
   where id = p_refund_request_id
     and reconciliation_claim_token = p_claim_token
     and reconciliation_claimed_at >= clock_timestamp() - interval '15 minutes'
     and refund_method = 'gateway'
     and status in ('provider_pending','manual_review');
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$defer$;

alter function private.pfa_claim_refunds_for_reconciliation(integer)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  owner to pfa_refund_reconcile_function_owner;

revoke all on function private.pfa_claim_refunds_for_reconciliation(integer)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
grant execute on function private.pfa_claim_refunds_for_reconciliation(integer)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  to pfa_refund_reconcile_worker_api;

commit;

  then
    raise exception 'Invalid refund reconciliation deferral';
  end if;
  update public.payment_refund_requests
     set reconciliation_claimed_at = clock_timestamp() - interval '15 minutes'
           + make_interval(secs => p_retry_after_seconds),
         reconciliation_claim_token = null,
         updated_at = clock_timestamp()
   where id = p_refund_request_id
     and reconciliation_claim_token = p_claim_token
     and reconciliation_claimed_at >= clock_timestamp() - interval '15 minutes'
     and refund_method = 'gateway'
     and status in ('provider_pending','manual_review');
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$defer$;

alter function private.pfa_claim_refunds_for_reconciliation(integer)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  owner to pfa_refund_reconcile_function_owner;

revoke all on function private.pfa_claim_refunds_for_reconciliation(integer)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
grant execute on function private.pfa_claim_refunds_for_reconciliation(integer)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  to pfa_refund_reconcile_worker_api;

commit;
 then
    raise exception 'Invalid refund reconciliation deferral';
  end if;
  update public.payment_refund_requests
     set reconciliation_claimed_at = clock_timestamp() - interval '15 minutes'
           + make_interval(secs => p_retry_after_seconds),
         reconciliation_claim_token = null,
         updated_at = clock_timestamp()
   where id = p_refund_request_id
     and reconciliation_claim_token = p_claim_token
     and reconciliation_claimed_at >= clock_timestamp() - interval '15 minutes'
     and refund_method = 'gateway'
     and status in ('provider_pending','manual_review');
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$defer$;

alter function private.pfa_claim_refunds_for_reconciliation(integer)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  owner to pfa_refund_reconcile_function_owner;
alter function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  owner to pfa_refund_reconcile_function_owner;

revoke all on function private.pfa_claim_refunds_for_reconciliation(integer)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
revoke all on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  from public, anon, authenticated, service_role, pfa_payment_runtime, pfa_refund_worker_api;
grant execute on function private.pfa_claim_refunds_for_reconciliation(integer)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)
  to pfa_refund_reconcile_worker_api;
grant execute on function private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)
  to pfa_refund_reconcile_worker_api;

commit;
