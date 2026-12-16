-- PFA Little Bowl platform — database migration draft
-- STATUS: NOT EXECUTED. Requires a dedicated PFA Supabase project and approval.
-- Target region preference: Mumbai (ap-south-1), subject to availability.
-- NEVER run this in either Sunfleurs project.
--
-- Public submissions and payment processing must go through trusted server-side
-- endpoints. No anon/authenticated INSERT policy is intentionally provided.
-- The service_role key must never be used in browser code.

begin;

create extension if not exists pgcrypto with schema extensions;

-- Roles are deliberately narrow. Only owner/admin can manage staff access.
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
  dedication_category text not null check (dedication_category in ('memorial','birthday','anniversary','general')),
  dedication_message text,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  request_status text not null default 'pending' check (request_status in ('pending','confirmed','cancelled','refunded')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','pending','paid','failed','refunded','offline_pending')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Do not add a unique constraint on sponsorship_date until PFA approves
-- one-sponsor-per-day versus multiple-sponsors-per-day.

create table if not exists public.flexible_donation_requests (
  id uuid primary key default gen_random_uuid(),
  donor_name text not null,
  phone text,
  email text,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  purpose text,
  dedication_message text,
  request_status text not null default 'pending' check (request_status in ('pending','confirmed','cancelled','refunded')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','pending','paid','failed','refunded','offline_pending')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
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
  status text not null default 'created' check (status in ('created','pending','verified_paid','failed','refunded','verification_required')),
  payment_method text not null check (payment_method in ('online','upi_offline','bank_transfer','cash','other')),
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  reference_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint payment_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  ),
  constraint payment_verification_fields check (
    (status <> 'verified_paid') or verified_at is not null
  )
);
create unique index if not exists payment_gateway_order_unique
  on public.payment_transactions(gateway, gateway_order_id)
  where gateway is not null and gateway_order_id is not null;
create unique index if not exists payment_gateway_payment_unique
  on public.payment_transactions(gateway, gateway_payment_id)
  where gateway is not null and gateway_payment_id is not null;

create table if not exists public.acknowledgements (
  id uuid primary key default gen_random_uuid(),
  payment_transaction_id uuid not null unique references public.payment_transactions(id),
  acknowledgement_number text not null unique,
  issued_at timestamptz not null default now(),
  channel text not null check (channel in ('email','whatsapp','manual')),
  delivery_status text not null default 'pending' check (delivery_status in ('pending','sent','failed','manual')),
  issued_by uuid references auth.users(id)
);

create table if not exists public.communication_consents (
  id uuid primary key default gen_random_uuid(),
  sponsor_day_request_id uuid references public.sponsor_day_requests(id),
  flexible_donation_request_id uuid references public.flexible_donation_requests(id),
  channel text not null check (channel in ('email','whatsapp')),
  purpose text not null check (purpose in ('receipt','transactional_update','reminder','annual_reminder','marketing')),
  consented boolean not null default false,
  consented_at timestamptz,
  withdrawn_at timestamptz,
  source text,
  policy_version text,
  created_at timestamptz not null default now(),
  constraint consent_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  ),
  constraint consent_timestamps check (
    (consented = false) or consented_at is not null
  )
);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  sponsor_day_request_id uuid references public.sponsor_day_requests(id),
  flexible_donation_request_id uuid references public.flexible_donation_requests(id),
  reminder_type text not null check (reminder_type in ('payment_followup','sponsorship_day','annual_remembrance')),
  scheduled_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','sent','paused','cancelled','failed')),
  channel text not null check (channel in ('email','whatsapp')),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reminder_exactly_one_request check (
    (sponsor_day_request_id is not null)::integer +
    (flexible_donation_request_id is not null)::integer = 1
  )
);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_event_id text not null,
  event_type text not null,
  received_at timestamptz not null default now(),
  signature_valid boolean not null default false,
  processing_status text not null default 'received' check (processing_status in ('received','processed','rejected','failed')),
  payload_redacted jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  unique(provider, provider_event_id)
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

-- Helper functions run with a fixed search_path. They expose only role predicates.
create or replace function public.pfa_current_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select ap.role
  from public.admin_profiles ap
  where ap.user_id = (select auth.uid())
    and ap.is_active = true
  limit 1
$$;

create or replace function public.pfa_has_any_role(allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.pfa_current_role() = any(allowed_roles), false)
$$;

revoke all on function public.pfa_current_role() from public;
revoke all on function public.pfa_has_any_role(text[]) from public;
grant execute on function public.pfa_current_role() to authenticated;
grant execute on function public.pfa_has_any_role(text[]) to authenticated;

-- Enable RLS everywhere. No anonymous policy is created.
alter table public.admin_profiles enable row level security;
alter table public.sponsor_day_requests enable row level security;
alter table public.flexible_donation_requests enable row level security;
alter table public.payment_transactions enable row level security;
alter table public.acknowledgements enable row level security;
alter table public.communication_consents enable row level security;
alter table public.reminders enable row level security;
alter table public.webhook_events enable row level security;
alter table public.admin_audit_log enable row level security;

-- Admin profile: users can see their own profile; owner/admin can see all profiles.
drop policy if exists pfa_admin_profiles_select on public.admin_profiles;
create policy pfa_admin_profiles_select on public.admin_profiles
for select to authenticated
using (user_id = (select auth.uid()) or public.pfa_has_any_role(array['owner','admin']));

-- Staff may read operational request records; changes go through trusted server functions.
drop policy if exists pfa_sponsor_requests_select on public.sponsor_day_requests;
create policy pfa_sponsor_requests_select on public.sponsor_day_requests
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','finance','support','viewer']));

drop policy if exists pfa_donation_requests_select on public.flexible_donation_requests;
create policy pfa_donation_requests_select on public.flexible_donation_requests
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','finance','support','viewer']));

drop policy if exists pfa_payments_select on public.payment_transactions;
create policy pfa_payments_select on public.payment_transactions
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','finance','viewer']));

drop policy if exists pfa_acknowledgements_select on public.acknowledgements;
create policy pfa_acknowledgements_select on public.acknowledgements
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','finance','support','viewer']));

drop policy if exists pfa_consents_select on public.communication_consents;
create policy pfa_consents_select on public.communication_consents
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','support','viewer']));

drop policy if exists pfa_reminders_select on public.reminders;
create policy pfa_reminders_select on public.reminders
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','support','viewer']));

drop policy if exists pfa_webhooks_select on public.webhook_events;
create policy pfa_webhooks_select on public.webhook_events
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin','finance']));

drop policy if exists pfa_audit_select on public.admin_audit_log;
create policy pfa_audit_select on public.admin_audit_log
for select to authenticated
using (public.pfa_has_any_role(array['owner','admin']));

-- Explicit privilege baseline: RLS is not a substitute for SQL privileges.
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
from anon, authenticated;

-- Authenticated staff receive read privileges only; row access is still RLS-filtered.
grant select on table
  public.admin_profiles,
  public.sponsor_day_requests,
  public.flexible_donation_requests,
  public.payment_transactions,
  public.acknowledgements,
  public.communication_consents,
  public.reminders,
  public.webhook_events,
  public.admin_audit_log
to authenticated;

-- Deliberately absent:
-- * anon/authenticated INSERT/UPDATE/DELETE policies
-- * browser-side payment verification
-- * public access to donor records
-- All writes are to be implemented as narrowly scoped server-side endpoints/RPCs,
-- with explicit validation, role checks, webhook idempotency and audit logging.
-- Additional hardening required before production:
-- * grant only necessary table privileges to authenticated; verify default grants
-- * ensure helper functions are owned by a trusted migration role
-- * test all RLS policies with each role and anon/authenticated sessions
-- * add audited server functions for approved staff workflows
-- * add updated_at triggers and retention/deletion rules
-- * add purpose-specific consent enforcement at actual message-send time
-- * enforce acknowledgement issuance only after verified payment in server logic
-- * provider-specific webhook signature and amount/currency/order validation
-- * PFA approval of fees, date rules, payment gateway, roles and receipt language

commit;
