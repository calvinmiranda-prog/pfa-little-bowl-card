-- PFA Little Bowl — refund ledger foundation
-- STATUS: REVIEW DRAFT ONLY. NOT EXECUTED, NOT APPROVED, NOT CONNECTED TO A PROVIDER.
-- Apply only after the core PFA schema, runtime identity and refund workflow have
-- been separately reviewed. This migration does not send or issue any refund.
--
-- Policy: a donor may request a refund without giving a reason. This foundation
-- records a full-payment refund request; partial refunds are deliberately not
-- modelled because PFA has not approved partial-refund rules.
--
-- Safety invariants:
-- 1. One full refund request per payment transaction.
-- 2. Idempotency key is unique and stable across retries.
-- 3. A provider timeout/unknown result is NOT a failure and must not trigger a
--    new provider refund attempt or a new idempotency key.
-- 4. Razorpay success requires provider-confirmed refund evidence before the
--    payment ledger may transition to refunded.
-- 5. Offline UPI/bank/cash refunds require separate human evidence; no claim
--    that this SQL can initiate an SBI UPI refund.
-- 6. Event history is append-only for application roles; no donor reason or
--    unnecessary donor PII is stored here.

begin;

create table if not exists public.payment_refund_requests (
  id uuid primary key default gen_random_uuid(),
  payment_transaction_id uuid not null unique
    references public.payment_transactions(id),
  request_key_hash text not null unique
    check (length(request_key_hash) between 32 and 128),
  amount_paise bigint not null check (amount_paise > 0),
  currency text not null default 'INR' check (currency = 'INR'),
  refund_method text not null
    check (refund_method in ('gateway','offline_manual')),
  status text not null default 'requested'
    check (status in (
      'requested','processing','provider_pending','manual_review',
      'succeeded','failed'
    )),
  provider_refund_id text,
  provider_idempotency_key text,
  provider_status text,
  provider_failure_code text,
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_by uuid references auth.users(id),
  completion_evidence_ref text,
  constraint refund_success_evidence check (
    status <> 'succeeded'
    or (
      completed_at is not null
      and nullif(btrim(completion_evidence_ref), '') is not null
      and (
        (refund_method = 'gateway'
          and nullif(btrim(provider_refund_id), '') is not null)
        or
        (refund_method = 'offline_manual' and completed_by is not null)
      )
    )
  ),
  constraint refund_provider_fields check (
    refund_method <> 'gateway'
    or status not in ('processing','provider_pending','manual_review','succeeded')
    or nullif(btrim(provider_idempotency_key), '') is not null
  )
);

create unique index if not exists payment_refund_provider_id_unique
  on public.payment_refund_requests(provider_refund_id)
  where provider_refund_id is not null;

create index if not exists payment_refund_status_requested_idx
  on public.payment_refund_requests(status, requested_at)
  where status not in ('succeeded','failed');

-- Immutable audit/event trail. Events contain references and status evidence,
-- never donor contact details, card data, secrets, or a mandatory reason.
create table if not exists public.payment_refund_events (
  id uuid primary key default gen_random_uuid(),
  refund_request_id uuid not null
    references public.payment_refund_requests(id),
  event_type text not null check (event_type in (
    'requested','provider_submitted','provider_pending',
    'provider_succeeded','provider_failed','outcome_unknown',
    'manual_review','offline_refund_confirmed','reconciled'
  )),
  previous_status text,
  new_status text not null,
  actor_user_id uuid references auth.users(id),
  provider_event_id text,
  evidence_reference text,
  metadata_redacted jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists payment_refund_events_request_idx
  on public.payment_refund_events(refund_request_id, created_at);

create or replace function private.pfa_reject_refund_event_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Refund event history is append-only';
end;
$$;

drop trigger if exists pfa_refund_events_immutable on public.payment_refund_events;
create trigger pfa_refund_events_immutable
before update or delete on public.payment_refund_events
for each row execute function private.pfa_reject_refund_event_mutation();

alter table public.payment_refund_requests enable row level security;
alter table public.payment_refund_events enable row level security;
revoke all privileges on table
  public.payment_refund_requests,
  public.payment_refund_events
from public, anon, authenticated;

revoke all on function private.pfa_reject_refund_event_mutation()
from public, anon, authenticated;

-- No runtime or staff grants are issued in this foundation. A later reviewed
-- transaction/RPC must atomically: lock the donation request first, then the
-- payment transaction, create/reuse the refund request by idempotency key,
-- append the event and audit row, and enforce actor permissions.
--
-- Required application workflow before use:
-- * Accept a donor request without asking for a reason.
-- * Only refund a verified captured payment; reject unpaid/failed payments.
-- * Lock in the same order as payment/webhook code: parent request, then payment.
-- * Derive refund amount and currency from the immutable payment ledger, never
--   from browser input. This draft supports full refund only.
-- * Use one provider idempotency key derived from the refund request identity.
-- * Persist provider submission before/with the call. If the network outcome is
--   unknown, move to provider_pending/manual_review and query provider state
--   using the same identity. Never submit a second refund merely because of a
--   timeout or missing response.
-- * Only mark succeeded and payment_transactions.status='refunded' after
--   provider-confirmed full refund, or authorised offline evidence.
-- * Reconcile duplicate, partial, pending, failed and out-of-order provider
--   events; do not infer success from a browser redirect.
-- * Append event + admin_audit_log in the same trusted DB transaction.
-- * Add tests for concurrent duplicate requests, changed-key replay, amount
--   tampering, provider timeout, duplicate/out-of-order webhook, unknown
--   provider outcome, offline evidence, permissions and immutable events.
--
-- This file is not included in the currently passing CI migration bundle.
-- It must not be executed against the live PFA Supabase project until the
-- complete workflow and grants are implemented, reviewed and approved.

commit;
