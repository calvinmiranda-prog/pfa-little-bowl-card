-- PFA Little Bowl platform — CORRECTED REVIEW DRAFT v4
-- STATUS: REVIEW DRAFT — core migration passed disposable PostgreSQL 17 CI run #11 (2026-12-31); NOT executed on PFA staging or production. NOT executed on PFA staging or production.
-- This is a separate proposed replacement for PFA_DATABASE_MIGRATION_DRAFT.sql.
-- The original GitHub file is untouched.
-- Intended only for a NEW, dedicated PFA Supabase project after PFA approval.
-- NEVER run this in either Sunfleurs project.
--
-- IMPORTANT PRE-DEPLOYMENT GATES:
-- 1. Confirm the dedicated PFA project, region, project owner and backup plan.
-- 2. Approve staff roles, donor-data access, retention rules and consent wording.
-- 3. Confirm gateway/provider and offline-payment verification procedures.
-- 4. Confirm sponsorship capacity/date rules, PFA-approved receipt wording and gateway technical constraints (no PFA donation minimum/maximum).
-- 5. Review this SQL with the implementer and test in a disposable staging project.
--
-- SECURITY DESIGN:
-- * No anon access and no browser-side writes to donor/payment tables.
-- * Sensitive writes must use narrowly scoped server endpoints/transactions.
-- * service_role must remain server-only and must never be placed in a browser.
-- * Role predicates live in a non-exposed private schema.
-- * Direct authenticated SELECT is limited to the user's own admin profile.
--   Donor/payment data should be served through reviewed, role-specific server
--   endpoints or carefully designed security_invoker views after approval.
-- * Payment evidence and request amount/currency are checked in database triggers.
-- * Acknowledgements cannot be inserted unless payment is verified.
-- * Consent and audit records are append-only for ordinary application workflows.
--
-- CI SCOPE: the new PostgreSQL 17 workflow validates this core migration only.
-- It does not validate the later Razorpay order, webhook, refund or worker
-- migrations. Treat all TODOs and downstream integration gates as release blockers.

begin;

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------
-- Core records
-- ---------------------------------------------------------------------------

create table if not exists public.admin_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  role text not null check (role in ('owner','admin','finance','support','viewer')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.sponsor_day_requests (
  id uuid primary key default gen_random_uuid(),
  sponsorship_date date not null,
  donor_name text not null,
  phone text,
  email text,
  dedication_category text not null
    check (dedication_category in ('memorial','birthday','anniversary','general')),
  dedication_message text,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  request_status text not null default 'pending'
    check (request_status in ('pending','confirmed','cancelled','refunded')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','pending','paid','failed','refunded','offline_pending')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Do not impose one-sponsor-per-date or a capacity cap until PFA decides.

create table if not exists public.flexible_donation_requests (
  id uuid primary key default gen_random_uuid(),
  donor_name text not null,
  phone text,
  email text,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  purpose text,
  dedication_message text,
  request_status text not null default 'pending'
    check (request_status in ('pending','confirmed','cancelled','refunded')),
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid','pending','paid','failed','refunded','offline_pending')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_event_id text not null,
  event_type text not null,
  received_at timestamptz not null default now(),
  signature_valid boolean not null default false,
  processing_status text not null default 'received'
    check (processing_status in ('received','processed','rejected','failed')),
  payload_redacted jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  unique(provider, provider_event_id)
);

create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  sponsor_day_request_id uuid references public.sponsor_day_requests(id),
  flexible_donation_request_id uuid references public.flexible_donation_requests(id),
  gateway text,
  gateway_order_id text,
  gateway_payment_id text,
  gateway_event_id text,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  status text not null default 'created'
    check (status in ('created','pending','verified_paid','failed','refunded','verification_required')),
  payment_method text not null
    check (payment_method in ('online','upi_offline','bank_transfer','cash','other')),
  verification_source text
    check (verification_source in ('gateway_webhook','offline_authorised')),
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  verification_reference text,
  reference_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payment_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  ),
  constraint payment_verification_evidence check (
    status <> 'verified_paid'
    or (
      verified_at is not null
      and verification_source is not null
      and (
        (verification_source = 'gateway_webhook'
          and payment_method = 'online'
          and gateway is not null
          and gateway_order_id is not null
          and gateway_payment_id is not null
          and gateway_event_id is not null
          and verified_by is null)
        or
        (verification_source = 'offline_authorised'
          and payment_method <> 'online'
          and verified_by is not null
          and nullif(btrim(verification_reference), '') is not null)
      )
    )
  )
);

create unique index if not exists payment_gateway_order_unique
  on public.payment_transactions(gateway, gateway_order_id)
  where gateway is not null and gateway_order_id is not null;
create unique index if not exists payment_gateway_payment_unique
  on public.payment_transactions(gateway, gateway_payment_id)
  where gateway is not null and gateway_payment_id is not null;
create unique index if not exists payment_gateway_event_unique
  on public.payment_transactions(gateway, gateway_event_id)
  where gateway is not null and gateway_event_id is not null;

create table if not exists public.acknowledgements (
  id uuid primary key default gen_random_uuid(),
  payment_transaction_id uuid not null unique
    references public.payment_transactions(id),
  acknowledgement_number text not null unique,
  issued_at timestamptz not null default now(),
  channel text not null check (channel in ('email','whatsapp','manual')),
  delivery_status text not null default 'pending'
    check (delivery_status in ('pending','sent','failed','manual')),
  issued_by uuid references auth.users(id)
);

-- Each row is an immutable consent event. A later row with consented=false
-- records withdrawal. Before every optional send, the latest event for that
-- request/channel/purpose must be checked by the sending service.
create table if not exists public.communication_consents (
  id uuid primary key default gen_random_uuid(),
  sponsor_day_request_id uuid references public.sponsor_day_requests(id),
  flexible_donation_request_id uuid references public.flexible_donation_requests(id),
  channel text not null check (channel in ('email','whatsapp','sms')),
  purpose text not null
    check (purpose in ('receipt','transactional_update','reminder','annual_reminder','marketing')),
  consented boolean not null,
  event_at timestamptz not null default now(),
  source text,
  policy_version text,
  constraint consent_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  )
);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  sponsor_day_request_id uuid references public.sponsor_day_requests(id),
  flexible_donation_request_id uuid references public.flexible_donation_requests(id),
  reminder_type text not null
    check (reminder_type in ('payment_followup','sponsorship_day','annual_remembrance')),
  scheduled_at timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','sent','paused','cancelled','failed')),
  channel text not null check (channel in ('email','whatsapp','sms')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reminder_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  )
);

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  before_snapshot jsonb,
  after_snapshot jsonb,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Indexes for foreign keys and common operational lookups
-- ---------------------------------------------------------------------------

create index if not exists sponsor_requests_date_idx
  on public.sponsor_day_requests(sponsorship_date);
create index if not exists sponsor_requests_status_created_idx
  on public.sponsor_day_requests(request_status, created_at desc);
create index if not exists donation_requests_status_created_idx
  on public.flexible_donation_requests(request_status, created_at desc);
create index if not exists payments_sponsor_request_idx
  on public.payment_transactions(sponsor_day_request_id)
  where sponsor_day_request_id is not null;
create index if not exists payments_donation_request_idx
  on public.payment_transactions(flexible_donation_request_id)
  where flexible_donation_request_id is not null;
create index if not exists payments_status_created_idx
  on public.payment_transactions(status, created_at desc);
create index if not exists acknowledgements_issued_at_idx
  on public.acknowledgements(issued_at desc);
create index if not exists consents_sponsor_lookup_idx
  on public.communication_consents
    (sponsor_day_request_id, channel, purpose, event_at desc)
  where sponsor_day_request_id is not null;
create index if not exists consents_donation_lookup_idx
  on public.communication_consents
    (flexible_donation_request_id, channel, purpose, event_at desc)
  where flexible_donation_request_id is not null;
create index if not exists reminders_due_idx
  on public.reminders(scheduled_at)
  where status = 'scheduled';
create index if not exists webhook_processing_idx
  on public.webhook_events(processing_status, received_at);

-- Dedicated non-login owner for the SECURITY DEFINER role predicates.
-- It can read only the three admin-profile columns needed by those predicates.
create role pfa_role_predicate_owner
  nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
-- The Supabase migration executor runs as postgres; grant it membership so it can
-- transfer SECURITY DEFINER function ownership to this dedicated NOLOGIN role.
grant pfa_role_predicate_owner to postgres;
grant usage on schema public, private, auth to pfa_role_predicate_owner;
-- PostgreSQL requires the new function owner to have CREATE on the target schema
-- during ALTER FUNCTION OWNER. Remove this temporary privilege immediately after.
grant create on schema private to pfa_role_predicate_owner;
grant execute on function auth.uid() to pfa_role_predicate_owner;
grant select (user_id, role, is_active)
  on public.admin_profiles to pfa_role_predicate_owner;
drop policy if exists pfa_role_predicate_owner_select on public.admin_profiles;
create policy pfa_role_predicate_owner_select
  on public.admin_profiles for select
  to pfa_role_predicate_owner using (true);

-- ---------------------------------------------------------------------------
-- Private role predicates. SECURITY DEFINER is used only so the function can
-- read admin_profiles despite its RLS. The function owner must be a trusted,
-- non-login migration/owner role. Keep this schema out of the Data API exposed
-- schemas. Do not grant EXECUTE to anon or PUBLIC.
-- ---------------------------------------------------------------------------

create or replace function private.pfa_current_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select ap.role
  from public.admin_profiles as ap
  where ap.user_id = (select auth.uid())
    and ap.is_active = true
  limit 1
$$;

create or replace function private.pfa_has_any_role(allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.pfa_current_role() = any(allowed_roles), false)
$$;

alter function private.pfa_current_role()
  owner to pfa_role_predicate_owner;
alter function private.pfa_has_any_role(text[])
  owner to pfa_role_predicate_owner;
revoke create on schema private from pfa_role_predicate_owner;
revoke all on function private.pfa_current_role() from public, anon, service_role;
revoke all on function private.pfa_has_any_role(text[]) from public, anon, service_role;
grant execute on function private.pfa_current_role() to authenticated;
grant execute on function private.pfa_has_any_role(text[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Integrity triggers
-- ---------------------------------------------------------------------------

create or replace function private.pfa_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function private.pfa_check_payment_request_match()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  expected_amount bigint;
  expected_currency text;
begin
  if new.sponsor_day_request_id is not null then
    select r.amount_paise, r.currency
      into expected_amount, expected_currency
      from public.sponsor_day_requests as r
      where r.id = new.sponsor_day_request_id
      for share;
  else
    select r.amount_paise, r.currency
      into expected_amount, expected_currency
      from public.flexible_donation_requests as r
      where r.id = new.flexible_donation_request_id
      for share;
  end if;

  if expected_amount is null then
    raise exception 'Payment request does not exist';
  end if;
  if new.amount_paise <> expected_amount or new.currency <> expected_currency then
    raise exception 'Payment amount/currency does not match the linked request';
  end if;

  if new.status = 'verified_paid' and new.verification_source = 'gateway_webhook' then
    if not exists (
      select 1
      from public.webhook_events as w
      where w.provider = new.gateway
        and w.provider_event_id = new.gateway_event_id
        and w.signature_valid = true
        and w.processing_status = 'processed'
    ) then
      raise exception 'Verified online payment requires a processed, signature-valid webhook event';
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.pfa_require_verified_payment_for_ack()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  payment_status text;
begin
  select p.status into payment_status
  from public.payment_transactions as p
  where p.id = new.payment_transaction_id
  for share;

  if payment_status is distinct from 'verified_paid' then
    raise exception 'Acknowledgement can only be issued for a verified payment';
  end if;
  return new;
end;
$$;

create or replace function private.pfa_reject_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'This record is append-only; create a correcting event instead';
end;
$$;

drop trigger if exists pfa_sponsor_updated_at on public.sponsor_day_requests;
create trigger pfa_sponsor_updated_at before update on public.sponsor_day_requests
for each row execute function private.pfa_set_updated_at();
drop trigger if exists pfa_donation_updated_at on public.flexible_donation_requests;
create trigger pfa_donation_updated_at before update on public.flexible_donation_requests
for each row execute function private.pfa_set_updated_at();
drop trigger if exists pfa_payment_updated_at on public.payment_transactions;
create trigger pfa_payment_updated_at before update on public.payment_transactions
for each row execute function private.pfa_set_updated_at();
drop trigger if exists pfa_reminder_updated_at on public.reminders;
create trigger pfa_reminder_updated_at before update on public.reminders
for each row execute function private.pfa_set_updated_at();
drop trigger if exists pfa_profile_updated_at on public.admin_profiles;
create trigger pfa_profile_updated_at before update on public.admin_profiles
for each row execute function private.pfa_set_updated_at();

drop trigger if exists pfa_payment_request_match on public.payment_transactions;
create trigger pfa_payment_request_match
before insert or update on public.payment_transactions
for each row execute function private.pfa_check_payment_request_match();

drop trigger if exists pfa_ack_verified_payment on public.acknowledgements;
create trigger pfa_ack_verified_payment
before insert or update on public.acknowledgements
for each row execute function private.pfa_require_verified_payment_for_ack();

drop trigger if exists pfa_consent_immutable on public.communication_consents;
create trigger pfa_consent_immutable
before update or delete on public.communication_consents
for each row execute function private.pfa_reject_mutation();

drop trigger if exists pfa_audit_immutable on public.admin_audit_log;
create trigger pfa_audit_immutable
before update or delete on public.admin_audit_log
for each row execute function private.pfa_reject_mutation();

-- ---------------------------------------------------------------------------
-- RLS and least-privilege grants
-- ---------------------------------------------------------------------------

alter table public.admin_profiles enable row level security;
alter table public.sponsor_day_requests enable row level security;
alter table public.flexible_donation_requests enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.acknowledgements enable row level security;
alter table public.communication_consents enable row level security;
alter table public.reminders enable row level security;
alter table public.webhook_events enable row level security;
alter table public.admin_audit_log enable row level security;

drop policy if exists pfa_admin_profiles_select on public.admin_profiles;
create policy pfa_admin_profiles_select on public.admin_profiles
for select to authenticated
using (
  user_id = (select auth.uid())
  or private.pfa_has_any_role(array['owner','admin'])
);

-- Donor/payment tables intentionally have no direct authenticated SELECT policy
-- or table grant in this first review version. Add approved, role-specific
-- security_invoker views or server endpoints only after PFA approves a field-
-- level access matrix. RLS is row-level, not column-level.

revoke all on table
  public.admin_profiles,
  public.sponsor_day_requests,
  public.flexible_donation_requests,
  public.payment_transactions,
  public.acknowledgements,
  public.communication_consents,
  public.reminders,
  public.webhook_events,
  public.admin_audit_log
from public, anon, authenticated, service_role;

grant select on table public.admin_profiles to authenticated;

-- Explicitly revoke direct function execution from untrusted API roles.
revoke all on function private.pfa_set_updated_at() from public, anon, authenticated, service_role;
revoke all on function private.pfa_check_payment_request_match() from public, anon, authenticated, service_role;
revoke all on function private.pfa_require_verified_payment_for_ack() from public, anon, authenticated, service_role;
revoke all on function private.pfa_reject_mutation() from public, anon, authenticated, service_role;


-- ---------------------------------------------------------------------------
-- Additional integrity controls added in review version 3
-- ---------------------------------------------------------------------------

-- An offline verifier must be an active PFA staff member with an approved
-- verification role. The trusted backend must set verified_by from the
-- authenticated staff identity, not from an arbitrary browser-supplied value.
create or replace function private.pfa_check_offline_verifier()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'verified_paid'
     and new.verification_source = 'offline_authorised' then
    if not exists (
      select 1
      from public.admin_profiles as ap
      where ap.user_id = new.verified_by
        and ap.is_active = true
        and ap.role in ('owner','admin','finance')
    ) then
      raise exception 'Offline payment verifier must be an active authorised PFA staff member';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists pfa_payment_offline_verifier on public.payment_transactions;
create trigger pfa_payment_offline_verifier
before insert or update on public.payment_transactions
for each row execute function private.pfa_check_offline_verifier();

-- Enforce an explicit payment status transition graph. A new payment attempt
-- starts at created. A verified payment can only move to refunded; failed and
-- refunded are terminal. Re-attempts should create a new transaction.
create or replace function private.pfa_check_payment_status_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if not (
      (old.status = 'created'
        and new.status in ('pending','failed','verification_required'))
      or
      (old.status = 'pending'
        and new.status in ('verified_paid','failed','verification_required'))
      or
      (old.status = 'verification_required'
        and new.status in ('pending','verified_paid','failed'))
      or
      (old.status = 'verified_paid' and new.status = 'refunded')
    ) then
      raise exception 'Invalid payment status transition: % -> %', old.status, new.status;
    end if;
  end if;

  -- Once a payment attempt exists, its request and expected amount/currency
  -- cannot be retargeted. Create a new attempt for a corrected request.
  if tg_op = 'UPDATE' and (
    new.sponsor_day_request_id is distinct from old.sponsor_day_request_id
    or new.flexible_donation_request_id is distinct from old.flexible_donation_request_id
    or new.amount_paise is distinct from old.amount_paise
    or new.currency is distinct from old.currency
    or new.payment_method is distinct from old.payment_method
  ) then
    raise exception 'Payment request, amount, currency and method are immutable; create a new attempt';
  end if;

  if tg_op = 'UPDATE' and old.status = 'verified_paid' and (
    new.verification_source is distinct from old.verification_source
    or new.verified_by is distinct from old.verified_by
    or new.verified_at is distinct from old.verified_at
    or new.verification_reference is distinct from old.verification_reference
    or new.gateway is distinct from old.gateway
    or new.gateway_order_id is distinct from old.gateway_order_id
    or new.gateway_payment_id is distinct from old.gateway_payment_id
    or new.gateway_event_id is distinct from old.gateway_event_id
  ) then
    raise exception 'Verified payment evidence is immutable; use an audited refund/reversal workflow';
  end if;

  return new;
end;
$$;

drop trigger if exists pfa_payment_status_transition on public.payment_transactions;
create trigger pfa_payment_status_transition
before update on public.payment_transactions
for each row execute function private.pfa_check_payment_status_transition();

-- Keep the linked request's summary payment_status aligned with its payment
-- attempts. This is a convenience summary only; payment_transactions remains
-- the authoritative ledger. A later trusted workflow must handle refunds and
-- multiple simultaneous attempts according to PFA-approved business rules.
create or replace function private.pfa_sync_request_payment_status()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sponsor_id uuid;
  v_donation_id uuid;
  v_status text;
begin
  if tg_op = 'DELETE' then
    raise exception 'Payment transactions cannot be deleted; use a refund/reversal status';
  end if;

  v_sponsor_id := new.sponsor_day_request_id;
  v_donation_id := new.flexible_donation_request_id;

  if v_sponsor_id is not null then
    perform 1
      from public.sponsor_day_requests as r
      where r.id = v_sponsor_id
      for update;

    select case
      when bool_or(p.status = 'verified_paid') then 'paid'
      when bool_or(p.status in ('created','pending','verification_required')
                   and p.payment_method <> 'online') then 'offline_pending'
      when bool_or(p.status in ('created','pending','verification_required')) then 'pending'
      when bool_or(p.status = 'refunded') then 'refunded'
      when bool_or(p.status = 'failed') then 'failed'
      else 'unpaid'
    end
    into v_status
    from public.payment_transactions as p
    where p.sponsor_day_request_id = v_sponsor_id;

    update public.sponsor_day_requests
      set payment_status = coalesce(v_status, 'unpaid')
      where id = v_sponsor_id;
  else
    perform 1
      from public.flexible_donation_requests as r
      where r.id = v_donation_id
      for update;

    select case
      when bool_or(p.status = 'verified_paid') then 'paid'
      when bool_or(p.status in ('created','pending','verification_required')
                   and p.payment_method <> 'online') then 'offline_pending'
      when bool_or(p.status in ('created','pending','verification_required')) then 'pending'
      when bool_or(p.status = 'refunded') then 'refunded'
      when bool_or(p.status = 'failed') then 'failed'
      else 'unpaid'
    end
    into v_status
    from public.payment_transactions as p
    where p.flexible_donation_request_id = v_donation_id;

    update public.flexible_donation_requests
      set payment_status = coalesce(v_status, 'unpaid')
      where id = v_donation_id;
  end if;

  return new;
end;
$$;

drop trigger if exists pfa_payment_sync_request_status on public.payment_transactions;
create trigger pfa_payment_sync_request_status
after insert or update on public.payment_transactions
for each row execute function private.pfa_sync_request_payment_status();

drop trigger if exists pfa_payment_no_delete on public.payment_transactions;
create trigger pfa_payment_no_delete
before delete on public.payment_transactions
for each row execute function private.pfa_sync_request_payment_status();

-- Prevent changing the expected amount/currency after any payment attempt has
-- been created. If a correction is required, cancel the request and create a
-- replacement request through an audited server-side workflow.
create or replace function private.pfa_lock_request_financial_terms()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.amount_paise is distinct from old.amount_paise
     or new.currency is distinct from old.currency then
    if tg_table_name = 'sponsor_day_requests' then
      if exists (
        select 1 from public.payment_transactions as p
        where p.sponsor_day_request_id = old.id
      ) then
        raise exception 'Request amount/currency cannot change after a payment attempt exists';
      end if;
    elsif tg_table_name = 'flexible_donation_requests' then
      if exists (
        select 1 from public.payment_transactions as p
        where p.flexible_donation_request_id = old.id
      ) then
        raise exception 'Request amount/currency cannot change after a payment attempt exists';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists pfa_sponsor_financial_terms on public.sponsor_day_requests;
create trigger pfa_sponsor_financial_terms
before update on public.sponsor_day_requests
for each row execute function private.pfa_lock_request_financial_terms();

drop trigger if exists pfa_donation_financial_terms on public.flexible_donation_requests;
create trigger pfa_donation_financial_terms
before update on public.flexible_donation_requests
for each row execute function private.pfa_lock_request_financial_terms();

-- Application roles must not be able to truncate append-only evidence tables.
-- Database owners/superusers remain a break-glass trust boundary and must be
-- tightly controlled and audited operationally.
revoke truncate on table
  public.communication_consents,
  public.admin_audit_log,
  public.payment_transactions,
  public.webhook_events
from public, anon, authenticated, service_role;

-- Trigger functions are not callable as ordinary RPC functions.
revoke all on function private.pfa_check_offline_verifier() from public, anon, authenticated, service_role;
revoke all on function private.pfa_check_payment_status_transition() from public, anon, authenticated, service_role;
revoke all on function private.pfa_sync_request_payment_status() from public, anon, authenticated, service_role;
revoke all on function private.pfa_lock_request_financial_terms() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Deployment and application TODOs — MUST be resolved before production
-- ---------------------------------------------------------------------------
-- A. Provision the first owner out-of-band using a trusted operator procedure.
--    Never allow public signup or user-editable metadata to assign a role.
--    Audit every subsequent role grant, revocation and deactivation.
-- B. Decide and document a donor-data field/role matrix. Create restricted
--    security_invoker views (Postgres 15+) or server endpoints. Do not simply
--    grant SELECT on the base donor tables to all staff.
-- C. Implement narrow server-side write transactions for public submissions,
--    staff edits, gateway order creation, refunds, webhook processing,
--    acknowledgement issuance and audit logging. Validate auth and role on
--    every staff action. service_role bypasses RLS; do not rely on RLS alone.
-- D. Webhook handler must verify the provider signature against the raw request
--    body before recording signature_valid=true; validate provider, order ID,
--    payment ID, amount, currency and linked request; use event uniqueness and
--    row locking/idempotency to handle retries and concurrency.
-- E. Offline verifier role is now checked by a trigger, but the trusted backend
--    must derive verified_by from the authenticated staff session and record
--    evidence plus the audit event in the same transaction. Never accept a
--    browser-supplied actor identity or success redirect as proof.
-- F. Payment transition graph and request payment_status summary are now
--    guarded by triggers. Review the chosen graph and multi-attempt/refund
--    semantics with PFA before staging; payment_transactions remains ledger.
-- G. The audit table is append-only for application roles and TRUNCATE is
--    revoked from API roles. However, audit events are NOT yet automatically
--    generated for every sensitive operation. Implement each business action
--    and its audit insert in the same trusted server-side database transaction.
--    Database owner/superuser access remains a separately controlled boundary.
-- H. Before sending reminders/marketing, query the latest consent event for
--    that exact request + channel + purpose immediately before sending.
--    A withdrawal must stop future optional sends. This sender is not included.
-- I. Add a documented retention/anonymisation schedule and redact secrets,
--    full payment credentials and unnecessary personal data from webhook logs.
-- J. Confirm PFA's sponsorship date capacity rule, donation minimum/maximum,
--    gateway, acknowledgement/receipt language, privacy notice and tax claims.
--    Do not make 80G/tax-deductibility claims until documentary verification.
-- K. Test in a disposable staging project using fictional data:
--    anon; authenticated without profile; inactive user; each of the five roles;
--    role changes; cross-role reads; no direct writes; mismatched amount/currency;
--    missing/invalid webhook evidence; duplicate/concurrent webhook delivery;
--    invalid offline verifier; every status transition; acknowledgement before/
--    after verification; consent withdrawal; refunds and multiple attempts.
-- L. Confirm Supabase Data API exposed schemas and default privileges separately.
--    Keep private schema unexposed; inspect grants and function ownership after
--    deployment. Review every future UPDATE policy with USING and WITH CHECK.
--
-- This migration is intentionally conservative: it does not yet grant staff
-- access to donor/payment tables. The field-level matrix, trusted write layer,
-- atomic audit workflows and consent-aware sender must be completed before
-- an operational admin dashboard or production processing can work.


-- ---------------------------------------------------------------------------
-- Harden future objects against Supabase's currently observed broad defaults.
-- This project currently grants new public tables to anon/authenticated/
-- service_role and new functions to PUBLIC/API roles. Revoke those defaults
-- for objects subsequently created by postgres (including the additive
-- order-attempt and refund migrations). Each migration must then grant only
-- the exact privileges its dedicated runtime requires.
-- ---------------------------------------------------------------------------

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;
alter default privileges for role postgres
  revoke execute on functions from public;

commit;