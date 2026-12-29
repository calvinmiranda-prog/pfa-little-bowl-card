-- PFA Little Bowl — additive Razorpay order-idempotency schema proposal
-- STATUS: DESIGN DRAFT ONLY. DO NOT EXECUTE.
-- Depends on the reviewed v4 payment_transactions table.
-- This file deliberately does not grant access or create RLS policies.
-- The dedicated payment-service role and trigger execution model must be
-- approved and tested before any executable migration is produced.

begin;

create table public.payment_order_attempts (
  id uuid primary key default gen_random_uuid(),

  request_type text not null
    check (request_type in ('sponsor_day', 'flexible_donation')),
  request_id uuid not null,

  -- Store only the SHA-256 digest of the client idempotency key, never the
  -- raw key. The API must validate a high-entropy key before hashing it.
  idempotency_key_hash bytea not null unique
    check (octet_length(idempotency_key_hash) = 32),

  payment_transaction_id uuid not null unique
    references public.payment_transactions(id),

  amount_paise bigint not null check (amount_paise > 0),
  currency text not null check (currency = 'INR'),

  -- Persist the receipt before making the external provider request.
  provider_receipt text not null unique
    check (length(provider_receipt) between 1 and 40),
  provider_order_id text unique,

  state text not null default 'creating'
    check (state in (
      'creating',
      'created',
      'reconciliation_required',
      'failed_confirmed',
      'completed'
    )),

  last_error_code text
    check (last_error_code is null or length(last_error_code) <= 80),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reconciled_at timestamptz,

  constraint payment_order_attempts_provider_order_state
    check (
      (state in ('created','completed') and provider_order_id is not null)
      or state not in ('created','completed')
    )
);

-- At most one active attempt for a donation request. A completed payment
-- attempt or a provider failure conclusively confirmed as not created is
-- terminal and no longer blocks a later, separately authorised attempt.
create unique index payment_order_attempts_one_active_per_request
  on public.payment_order_attempts(request_type, request_id)
  where state in ('creating','created','reconciliation_required');

create index payment_order_attempts_reconciliation_queue
  on public.payment_order_attempts(created_at)
  where state in ('creating','reconciliation_required');


create or replace function private.pfa_check_order_attempt_matches_payment()
returns trigger
language plpgsql
set search_path = ''
as $fn$
declare
  v_sponsor_request_id uuid;
  v_flexible_request_id uuid;
  v_amount bigint;
  v_currency text;
begin
  select p.sponsor_day_request_id, p.flexible_donation_request_id,
         p.amount_paise, p.currency
    into v_sponsor_request_id, v_flexible_request_id, v_amount, v_currency
    from public.payment_transactions as p
   where p.id = new.payment_transaction_id
   for share;

  if not found then
    raise exception 'Payment transaction does not exist';
  end if;

  if v_sponsor_request_id is not null then
    if new.request_type <> 'sponsor_day'
       or new.request_id <> v_sponsor_request_id then
      raise exception 'Order attempt request does not match payment transaction';
    end if;
  else
    if new.request_type <> 'flexible_donation'
       or new.request_id <> v_flexible_request_id then
      raise exception 'Order attempt request does not match payment transaction';
    end if;
  end if;

  if new.amount_paise <> v_amount or new.currency <> v_currency then
    raise exception 'Order attempt amount/currency does not match payment transaction';
  end if;

  return new;
end;
$fn$;

create trigger pfa_order_attempt_matches_payment
before insert or update on public.payment_order_attempts
for each row execute function private.pfa_check_order_attempt_matches_payment();

create or replace function private.pfa_guard_order_attempt_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.request_type is distinct from old.request_type
     or new.request_id is distinct from old.request_id
     or new.idempotency_key_hash is distinct from old.idempotency_key_hash
     or new.payment_transaction_id is distinct from old.payment_transaction_id
     or new.amount_paise is distinct from old.amount_paise
     or new.currency is distinct from old.currency
     or new.provider_receipt is distinct from old.provider_receipt then
    raise exception 'Order attempt identity and financial snapshot are immutable';
  end if;

  if new.state is distinct from old.state and not (
    (old.state = 'creating'
      and new.state in ('created','reconciliation_required','failed_confirmed','completed'))
    or
    (old.state = 'created'
      and new.state in ('reconciliation_required','completed'))
    or
    (old.state = 'reconciliation_required'
      and new.state in ('created','failed_confirmed','completed'))
  ) then
    raise exception 'Invalid order attempt state transition: % -> %', old.state, new.state;
  end if;

  if old.provider_order_id is not null
     and new.provider_order_id is distinct from old.provider_order_id then
    raise exception 'Provider order ID is immutable once attached';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger pfa_guard_order_attempt_update
before update on public.payment_order_attempts
for each row execute function private.pfa_guard_order_attempt_update();

alter table public.payment_order_attempts enable row level security;

-- Intentionally no policies and no grants here. The application must not
-- receive direct donor-facing access. Add only after the backend database
-- identity and its narrow server-side workflow are designed and tested.

commit;

-- IMPLEMENTATION NOTES / GATES
-- 1. API requires a random Idempotency-Key header and hashes it with SHA-256.
--    Same hash + same request returns the same attempt; same hash + different
--    request returns 409. Never return an order belonging to another request.
-- 2. Claim row + payment_transactions row in one short DB transaction, then
--    call Razorpay outside the DB transaction.
-- 3. Persist provider_receipt before the provider call. On uncertain result,
--    set reconciliation_required; never create a new receipt automatically.
-- 4. On recovery, fetch by receipt and validate exactly one order's receipt,
--    amount, currency and PFA transaction metadata before attaching its ID.
-- 5. When a verified webhook makes the linked payment_transaction verified_paid,
--    transition the attempt to completed in the same DB transaction.
-- 6. A new attempt after failed_confirmed requires PFA-approved retry rules.
-- 7. Decide how to reconcile an old created attempt whose Razorpay order expires
--    or is confirmed failed; do not assume provider order expiry alone proves
--    that no payment can be captured or that a retry is safe.
-- 8. Add RLS/grants only after testing the dedicated NO-BYPASSRLS DB role and
--    payment/request summary triggers. Do not use postgres or service_role as
--    the normal payment API identity.
-- 9. This additive schema has been parser/integration-tested after v4 in disposable PostgreSQL 17 CI only; it has not been applied to the live PFA project.
