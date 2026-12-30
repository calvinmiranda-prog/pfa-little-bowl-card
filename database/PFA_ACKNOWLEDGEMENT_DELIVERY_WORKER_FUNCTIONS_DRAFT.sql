-- PFA Little Bowl — isolated acknowledgement delivery worker API
-- STATUS: REVIEW DRAFT ONLY. Disposable PostgreSQL CI only. NOT approved or applied to Supabase.
-- Separate from pfa_acknowledgement_function_owner (issuance trigger owner).

begin;

create role pfa_ack_delivery_function_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role pfa_ack_delivery_worker_api
  nologin nosuperuser nocreatedb noreplication nobypassrls;

grant usage, create on schema private to pfa_ack_delivery_function_owner;
grant usage on schema public to pfa_ack_delivery_function_owner;
grant usage on schema private to pfa_ack_delivery_worker_api;

-- Minimal column grants for the SECURITY DEFINER owner.
grant select (id, acknowledgement_id, channel, status, attempt_count,
              next_attempt_at, created_at, claimed_at, claim_token)
  on public.acknowledgement_delivery_outbox to pfa_ack_delivery_function_owner;
grant update (status, attempt_count, next_attempt_at, claimed_at, claim_token,
              last_error_code, updated_at, sent_at)
  on public.acknowledgement_delivery_outbox to pfa_ack_delivery_function_owner;
grant select (id, payment_transaction_id, acknowledgement_number, delivery_status)
  on public.acknowledgements to pfa_ack_delivery_function_owner;
grant update (delivery_status) on public.acknowledgements
  to pfa_ack_delivery_function_owner;
grant select (id, sponsor_day_request_id, flexible_donation_request_id,
              status, payment_method)
  on public.payment_transactions to pfa_ack_delivery_function_owner;
grant select (id, email, phone) on public.sponsor_day_requests
  to pfa_ack_delivery_function_owner;
grant select (id, email, phone) on public.flexible_donation_requests
  to pfa_ack_delivery_function_owner;
grant select (id, sponsor_day_request_id, flexible_donation_request_id,
              channel, purpose, consented, event_at)
  on public.communication_consents to pfa_ack_delivery_function_owner;

-- RLS is explicit for the dedicated NOLOGIN owner. Column privileges remain
-- the field-level boundary. This owner is not a member of any application role.
drop policy if exists pfa_ack_delivery_outbox_select on public.acknowledgement_delivery_outbox;
create policy pfa_ack_delivery_outbox_select on public.acknowledgement_delivery_outbox
  for select to pfa_ack_delivery_function_owner using (true);
drop policy if exists pfa_ack_delivery_outbox_update on public.acknowledgement_delivery_outbox;
create policy pfa_ack_delivery_outbox_update on public.acknowledgement_delivery_outbox
  for update to pfa_ack_delivery_function_owner using (true) with check (true);
drop policy if exists pfa_ack_delivery_ack_select on public.acknowledgements;
create policy pfa_ack_delivery_ack_select on public.acknowledgements
  for select to pfa_ack_delivery_function_owner using (true);
drop policy if exists pfa_ack_delivery_ack_update on public.acknowledgements;
create policy pfa_ack_delivery_ack_update on public.acknowledgements
  for update to pfa_ack_delivery_function_owner using (true) with check (true);
drop policy if exists pfa_ack_delivery_payment_select on public.payment_transactions;
create policy pfa_ack_delivery_payment_select on public.payment_transactions
  for select to pfa_ack_delivery_function_owner using (true);
drop policy if exists pfa_ack_delivery_sponsor_select on public.sponsor_day_requests;
create policy pfa_ack_delivery_sponsor_select on public.sponsor_day_requests
  for select to pfa_ack_delivery_function_owner using (true);
drop policy if exists pfa_ack_delivery_flexible_select on public.flexible_donation_requests;
create policy pfa_ack_delivery_flexible_select on public.flexible_donation_requests
  for select to pfa_ack_delivery_function_owner using (true);
drop policy if exists pfa_ack_delivery_consent_select on public.communication_consents;
create policy pfa_ack_delivery_consent_select on public.communication_consents
  for select to pfa_ack_delivery_function_owner using (true);

create or replace function private.pfa_claim_acknowledgement_batch(
  p_batch_size integer,
  p_max_attempts integer
)
returns table (
  outbox_id uuid,
  acknowledgement_id uuid,
  acknowledgement_number text,
  channel text,
  attempt_count integer,
  claim_token uuid
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_batch_size is null or p_batch_size < 1 or p_batch_size > 100
     or p_max_attempts is null or p_max_attempts < 1 or p_max_attempts > 20 then
    raise exception 'Invalid acknowledgement batch limits';
  end if;

  with expired as (
    update public.acknowledgement_delivery_outbox o
       set status = case when o.attempt_count >= p_max_attempts
                         then 'manual_review' else 'failed' end,
           next_attempt_at = now(), updated_at = now(),
           last_error_code = 'worker_lease_expired',
           claimed_at = null, claim_token = null
     where o.status = 'sending'
       and o.claimed_at < now() - interval '10 minutes'
    returning o.acknowledgement_id, o.status
  )
  update public.acknowledgements a
     set delivery_status = 'manual'
    from expired e
   where e.acknowledgement_id = a.id and e.status = 'manual_review';

  return query
  with eligible as (
    select o.id
      from public.acknowledgement_delivery_outbox o
      join public.acknowledgements a on a.id = o.acknowledgement_id
      join public.payment_transactions p on p.id = a.payment_transaction_id
      left join public.sponsor_day_requests s on s.id = p.sponsor_day_request_id
      left join public.flexible_donation_requests f on f.id = p.flexible_donation_request_id
     where o.status in ('queued','failed')
       and o.next_attempt_at <= now()
       and p.status = 'verified_paid'
       and (
         (o.channel = 'email'
          and nullif(btrim(coalesce(s.email,f.email)), '') is not null
          and coalesce(
            (select c.consented from public.communication_consents c
              where c.purpose='receipt' and c.channel='email'
                and ((p.sponsor_day_request_id is not null and c.sponsor_day_request_id=p.sponsor_day_request_id)
                  or (p.flexible_donation_request_id is not null and c.flexible_donation_request_id=p.flexible_donation_request_id))
              order by c.event_at desc,c.id desc limit 1), false))
         or
         (o.channel = 'whatsapp'
          and nullif(btrim(coalesce(s.phone,f.phone)), '') is not null
          and coalesce(
            (select c.consented from public.communication_consents c
              where c.purpose='receipt' and c.channel='whatsapp'
                and ((p.sponsor_day_request_id is not null and c.sponsor_day_request_id=p.sponsor_day_request_id)
                  or (p.flexible_donation_request_id is not null and c.flexible_donation_request_id=p.flexible_donation_request_id))
              order by c.event_at desc,c.id desc limit 1), false))
       )
     order by o.created_at,o.id
     limit p_batch_size
     for update of o skip locked
  ), claimed as (
    update public.acknowledgement_delivery_outbox o
       set status='sending', attempt_count=o.attempt_count+1,
           claimed_at=clock_timestamp(), claim_token=gen_random_uuid(),
           updated_at=now(), last_error_code=null
      from eligible e
     where o.id=e.id and o.status in ('queued','failed')
    returning o.id,o.acknowledgement_id,o.channel,o.attempt_count,o.claim_token
  )
  select c.id,c.acknowledgement_id,a.acknowledgement_number,
         c.channel,c.attempt_count,c.claim_token
    from claimed c
    join public.acknowledgements a on a.id=c.acknowledgement_id;
end;
$$;

create or replace function private.pfa_get_acknowledgement_send_context(
  p_outbox_id uuid,
  p_claim_token uuid
)
returns table (recipient text, acknowledgement_number text)
language sql
security definer
set search_path = ''
as $$
  select case when o.channel='email'
              then nullif(btrim(coalesce(s.email,f.email)), '')
              else nullif(btrim(coalesce(s.phone,f.phone)), '') end,
         a.acknowledgement_number
    from public.acknowledgement_delivery_outbox o
    join public.acknowledgements a on a.id=o.acknowledgement_id
    join public.payment_transactions p on p.id=a.payment_transaction_id
    left join public.sponsor_day_requests s on s.id=p.sponsor_day_request_id
    left join public.flexible_donation_requests f on f.id=p.flexible_donation_request_id
   where o.id=p_outbox_id and o.claim_token=p_claim_token
     and o.status='sending' and p.status='verified_paid'
     and (
       (o.channel='email' and exists (
         select 1 from public.communication_consents c
          where c.purpose='receipt' and c.channel='email' and c.consented is true
            and ((p.sponsor_day_request_id is not null and c.sponsor_day_request_id=p.sponsor_day_request_id)
              or (p.flexible_donation_request_id is not null and c.flexible_donation_request_id=p.flexible_donation_request_id))
            and c.event_at = (select max(c2.event_at) from public.communication_consents c2
              where c2.purpose='receipt' and c2.channel='email'
                and ((p.sponsor_day_request_id is not null and c2.sponsor_day_request_id=p.sponsor_day_request_id)
                  or (p.flexible_donation_request_id is not null and c2.flexible_donation_request_id=p.flexible_donation_request_id)))
       ))
       or
       (o.channel='whatsapp' and exists (
         select 1 from public.communication_consents c
          where c.purpose='receipt' and c.channel='whatsapp' and c.consented is true
            and ((p.sponsor_day_request_id is not null and c.sponsor_day_request_id=p.sponsor_day_request_id)
              or (p.flexible_donation_request_id is not null and c.flexible_donation_request_id=p.flexible_donation_request_id))
            and c.event_at = (select max(c2.event_at) from public.communication_consents c2
              where c2.purpose='receipt' and c2.channel='whatsapp'
                and ((p.sponsor_day_request_id is not null and c2.sponsor_day_request_id=p.sponsor_day_request_id)
                  or (p.flexible_donation_request_id is not null and c2.flexible_donation_request_id=p.flexible_donation_request_id)))
       ))
     )
     and case when o.channel='email'
              then nullif(btrim(coalesce(s.email,f.email)), '') is not null
              else nullif(btrim(coalesce(s.phone,f.phone)), '') is not null end;
$$;

create or replace function private.pfa_finalize_acknowledgement_delivery(
  p_outbox_id uuid,
  p_claim_token uuid,
  p_result_kind text,
  p_safe_error_code text,
  p_retry_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ack_id uuid;
  v_attempt integer;
  v_status text;
begin
  if p_result_kind not in ('sent','retry','manual_review','suppressed')
     or (p_safe_error_code is not null and p_safe_error_code !~ '^[A-Za-z0-9_.-]{1,80}$')
     or (p_result_kind='retry' and p_retry_at is null) then
    raise exception 'Invalid acknowledgement delivery outcome';
  end if;

  select o.acknowledgement_id,o.attempt_count
    into v_ack_id,v_attempt
    from public.acknowledgement_delivery_outbox o
   where o.id=p_outbox_id and o.claim_token=p_claim_token and o.status='sending'
   for update;
  if not found then return 'claim_lost'; end if;

  v_status := case
    when p_result_kind='sent' then 'sent'
    when p_result_kind='retry' and v_attempt < 8 then 'failed'
    else 'manual_review' end;

  update public.acknowledgement_delivery_outbox
     set status=v_status,
         sent_at=case when v_status='sent' then now() else sent_at end,
         next_attempt_at=case when v_status='failed' then p_retry_at else next_attempt_at end,
         claimed_at=null,claim_token=null,
         last_error_code=case when v_status='sent' then null else coalesce(p_safe_error_code,p_result_kind) end,
         updated_at=now()
   where id=p_outbox_id;

  update public.acknowledgements
     set delivery_status=case when v_status='sent' then 'sent'
                              when v_status='failed' then 'failed' else 'manual' end
   where id=v_ack_id;

  return v_status;
end;
$$;

alter function private.pfa_claim_acknowledgement_batch(integer,integer)
  owner to pfa_ack_delivery_function_owner;
alter function private.pfa_get_acknowledgement_send_context(uuid,uuid)
  owner to pfa_ack_delivery_function_owner;
alter function private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)
  owner to pfa_ack_delivery_function_owner;

revoke all on function private.pfa_claim_acknowledgement_batch(integer,integer)
  from public,anon,authenticated,service_role,pfa_acknowledgement_function_owner,pfa_payment_runtime;
revoke all on function private.pfa_get_acknowledgement_send_context(uuid,uuid)
  from public,anon,authenticated,service_role,pfa_acknowledgement_function_owner,pfa_payment_runtime;
revoke all on function private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)
  from public,anon,authenticated,service_role,pfa_acknowledgement_function_owner,pfa_payment_runtime;

grant execute on function private.pfa_claim_acknowledgement_batch(integer,integer)
  to pfa_ack_delivery_worker_api;
grant execute on function private.pfa_get_acknowledgement_send_context(uuid,uuid)
  to pfa_ack_delivery_worker_api;
grant execute on function private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)
  to pfa_ack_delivery_worker_api;

commit;
