-- PFA Little Bowl — dedicated reconciliation incident register
-- STATUS: REVIEW DRAFT. Apply only after v4 schema and payment runtime role.
-- The payment runtime can append incidents but cannot read, alter or resolve them.
-- Staff review/alerting is intentionally not granted by this migration.

begin;

create table if not exists public.payment_reconciliation_incidents (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  provider_event_id text not null,
  payment_transaction_id uuid not null references public.payment_transactions(id),
  gateway_order_id text not null,
  original_gateway_payment_id text not null,
  conflicting_gateway_payment_id text not null,
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null check (currency = 'INR'),
  incident_type text not null check (incident_type = 'conflicting_captured_payment_id'),
  status text not null default 'open' check (status in ('open','resolved')),
  resolution_note text,
  resolved_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (provider, provider_event_id),
  unique (provider, conflicting_gateway_payment_id),
  check (original_gateway_payment_id <> conflicting_gateway_payment_id),
  check (
    (status = 'open' and resolution_note is null and resolved_by is null and resolved_at is null)
    or
    (status = 'resolved' and length(trim(resolution_note)) > 0 and resolved_by is not null and resolved_at is not null)
  )
);

create index if not exists payment_reconciliation_incidents_open_idx
  on public.payment_reconciliation_incidents(created_at)
  where status = 'open';

alter table public.payment_reconciliation_incidents enable row level security;
revoke all privileges on table public.payment_reconciliation_incidents from public, anon, authenticated;
grant insert on table public.payment_reconciliation_incidents to pfa_payment_runtime;

drop policy if exists pfa_payment_runtime_incident_insert on public.payment_reconciliation_incidents;
create policy pfa_payment_runtime_incident_insert
  on public.payment_reconciliation_incidents
  for insert to pfa_payment_runtime with check (true);

commit;

-- No authenticated staff SELECT/UPDATE policy is granted yet. A separate
-- reviewed staff workflow must add role-scoped access, immutable audit logging,
-- concurrency-safe resolution and alert delivery before incidents are operable.
