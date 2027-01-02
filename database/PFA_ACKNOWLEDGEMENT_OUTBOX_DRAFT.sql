-- PFA Little Bowl — verified-payment acknowledgement and delivery outbox
-- REVIEW DRAFT only. Apply after the v4 review schema and staff workflow.
-- This migration is additive and is exercised only in disposable CI.

begin;

create sequence if not exists private.pfa_acknowledgement_number_seq;

create table if not exists public.acknowledgement_delivery_outbox (
  id uuid primary key default gen_random_uuid(),
  acknowledgement_id uuid not null references public.acknowledgements(id),
  channel text not null check (channel in ('email','whatsapp')),
  status text not null default 'queued'
    check (status in ('queued','sending','sent','failed','manual_review')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  claim_token uuid,
  sent_at timestamptz,
  unique (acknowledgement_id, channel)
);

-- Per-attempt ownership token prevents a worker whose lease expired from
-- finalising a later worker's claim. Safe for an already-created draft table.
alter table public.acknowledgement_delivery_outbox
  add column if not exists claim_token uuid;

create index if not exists acknowledgement_outbox_due_idx
  on public.acknowledgement_delivery_outbox(next_attempt_at, created_at)
  where status in ('queued','failed');

alter table public.acknowledgement_delivery_outbox enable row level security;
revoke all on table public.acknowledgement_delivery_outbox from public, anon, authenticated, pfa_payment_runtime;

-- A payment becomes verified only once. This trigger issues exactly one
-- acknowledgement in the same transaction and queues only an explicitly
-- consented receipt channel with an available contact address/number.
create or replace function private.pfa_issue_acknowledgement_after_verified_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ack_id uuid;
  v_ack_number text;
  v_channel text := 'manual';
  v_delivery_status text := 'manual';
  v_request_id uuid;
  v_email text;
  v_phone text;
  v_consent boolean := false;
begin
  if old.status = 'verified_paid' or new.status <> 'verified_paid' then
    return new;
  end if;

  if new.sponsor_day_request_id is not null then
    v_request_id := new.sponsor_day_request_id;
    select r.email, r.phone into v_email, v_phone
      from public.sponsor_day_requests r where r.id = v_request_id;
    select c.consented into v_consent
      from public.communication_consents c
     where c.sponsor_day_request_id = v_request_id
       and c.purpose = 'receipt' and c.channel = 'email'
     order by c.event_at desc, c.id desc limit 1;
    if coalesce(v_consent, false) and nullif(btrim(v_email), '') is not null then
      v_channel := 'email';
      v_delivery_status := 'pending';
    else
      v_consent := false;
      select c.consented into v_consent
        from public.communication_consents c
       where c.sponsor_day_request_id = v_request_id
         and c.purpose = 'receipt' and c.channel = 'whatsapp'
       order by c.event_at desc, c.id desc limit 1;
      if coalesce(v_consent, false) and nullif(btrim(v_phone), '') is not null then
        v_channel := 'whatsapp';
        v_delivery_status := 'pending';
      end if;
    end if;
  else
    v_request_id := new.flexible_donation_request_id;
    select r.email, r.phone into v_email, v_phone
      from public.flexible_donation_requests r where r.id = v_request_id;
    select c.consented into v_consent
      from public.communication_consents c
     where c.flexible_donation_request_id = v_request_id
       and c.purpose = 'receipt' and c.channel = 'email'
     order by c.event_at desc, c.id desc limit 1;
    if coalesce(v_consent, false) and nullif(btrim(v_email), '') is not null then
      v_channel := 'email';
      v_delivery_status := 'pending';
    else
      v_consent := false;
      select c.consented into v_consent
        from public.communication_consents c
       where c.flexible_donation_request_id = v_request_id
         and c.purpose = 'receipt' and c.channel = 'whatsapp'
       order by c.event_at desc, c.id desc limit 1;
      if coalesce(v_consent, false) and nullif(btrim(v_phone), '') is not null then
        v_channel := 'whatsapp';
        v_delivery_status := 'pending';
      end if;
    end if;
  end if;

  v_ack_number := 'PFA-LB-' || to_char(clock_timestamp() at time zone 'UTC', 'YYYY')
    || '-' || lpad(nextval('private.pfa_acknowledgement_number_seq'::regclass)::text, 8, '0');

  insert into public.acknowledgements
    (payment_transaction_id, acknowledgement_number, channel, delivery_status)
  values (new.id, v_ack_number, v_channel, v_delivery_status)
  on conflict (payment_transaction_id) do nothing
  returning id into v_ack_id;

  if v_ack_id is null then
    return new;
  end if;

  if v_channel in ('email','whatsapp') then
    insert into public.acknowledgement_delivery_outbox
      (acknowledgement_id, channel, status)
    values (v_ack_id, v_channel, 'queued')
    on conflict (acknowledgement_id, channel) do nothing;
  end if;

  insert into public.admin_audit_log
    (actor_user_id, action, entity_type, entity_id, before_snapshot, after_snapshot)
  values
    (null, 'acknowledgement.issued', 'acknowledgement', v_ack_id, null,
     jsonb_build_object(
       'acknowledgement_number', v_ack_number,
       'payment_transaction_id', new.id,
       'channel', v_channel,
       'delivery_status', v_delivery_status
     ));

  return new;
end;
$$;

drop trigger if exists pfa_issue_acknowledgement_after_verified_payment
  on public.payment_transactions;
create trigger pfa_issue_acknowledgement_after_verified_payment
after update of status on public.payment_transactions
for each row
when (old.status is distinct from new.status and new.status = 'verified_paid')
execute function private.pfa_issue_acknowledgement_after_verified_payment();

revoke all on function private.pfa_issue_acknowledgement_after_verified_payment()
  from public, anon, authenticated, pfa_payment_runtime;

commit;

-- No delivery worker or donor-facing retrieval endpoint is enabled by this
-- migration. Outbox rows are durable work items for a separately approved
-- worker. The worker must re-check current consent and recipient data at send
-- time, claim rows with SKIP LOCKED, and use idempotent provider operations.
