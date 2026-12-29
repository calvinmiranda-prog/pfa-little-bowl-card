-- PFA Little Bowl — atomic claim of one authorised gateway refund for submission
-- STATUS: REVIEW DRAFT. Requires refund ledger, request transaction and runtime role.
-- This function does not call Razorpay. It commits processing before network I/O.
begin;

create or replace function private.pfa_claim_refund_submission()
returns table (
  refund_request_id uuid,
  payment_transaction_id uuid,
  provider_payment_id text,
  amount_paise bigint,
  currency text,
  provider_idempotency_key text,
  provider_receipt text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_initial record;
  v_payment record;
  v_refund record;
  v_request_id uuid;
  v_request_table text;
  v_receipt text;
begin
  -- Select a candidate without locking. Every actual lock follows the shared
  -- order: parent donation request -> payment transaction -> refund request.
  select r.id as refund_id, p.id as payment_id,
         p.sponsor_day_request_id, p.flexible_donation_request_id
    into v_initial
    from public.payment_refund_requests r
    join public.payment_transactions p on p.id = r.payment_transaction_id
   where r.refund_method = 'gateway'
     and r.status = 'requested'
   order by r.requested_at, r.id
   limit 1;

  if not found then return; end if;

  v_request_id := coalesce(v_initial.sponsor_day_request_id,
                           v_initial.flexible_donation_request_id);
  v_request_table := case
    when v_initial.sponsor_day_request_id is not null then 'sponsor_day_requests'
    when v_initial.flexible_donation_request_id is not null then 'flexible_donation_requests'
    else null end;
  if v_request_id is null or v_request_table is null then
    raise exception 'Refund parent request mapping is invalid';
  end if;

  if v_request_table = 'sponsor_day_requests' then
    perform 1 from public.sponsor_day_requests
     where id = v_request_id for update;
  else
    perform 1 from public.flexible_donation_requests
     where id = v_request_id for update;
  end if;
  if not found then raise exception 'Refund parent request is missing'; end if;

  select p.id, p.sponsor_day_request_id, p.flexible_donation_request_id,
         p.gateway, p.gateway_payment_id, p.amount_paise, p.currency, p.status
    into v_payment
    from public.payment_transactions p
   where id = v_initial.payment_id
   for update;
  if not found
     or v_payment.sponsor_day_request_id is distinct from v_initial.sponsor_day_request_id
     or v_payment.flexible_donation_request_id is distinct from v_initial.flexible_donation_request_id then
    raise exception 'Refund payment mapping changed; retry';
  end if;

  select r.id, r.payment_transaction_id, r.amount_paise, r.currency, r.refund_method,
         r.status, r.provider_idempotency_key
    into v_refund
    from public.payment_refund_requests r
   where r.id = v_initial.refund_id
   for update;
  if not found or v_refund.status <> 'requested'
     or v_refund.refund_method <> 'gateway'
     or v_payment.status <> 'verified_paid'
     or v_payment.gateway <> 'razorpay'
     or nullif(btrim(v_payment.gateway_payment_id), '') is null
     or v_refund.amount_paise <> v_payment.amount_paise
     or v_refund.currency <> v_payment.currency
     or nullif(btrim(v_refund.provider_idempotency_key), '') is null then
    return;
  end if;

  -- Razorpay receipt limit is 40 characters. Derive a stable, compact receipt
  -- from the immutable refund UUID; keep the longer idempotency key unchanged.
  v_receipt := 'pfa_' || replace(v_refund.id::text, '-', '');

  update public.payment_refund_requests
     set status = 'processing', updated_at = now()
   where id = v_refund.id;

  return query select v_refund.id, v_payment.id, v_payment.gateway_payment_id,
                      v_refund.amount_paise, v_refund.currency,
                      v_refund.provider_idempotency_key, v_receipt;
end;
$$;

revoke all on function private.pfa_claim_refund_submission()
  from public, anon, authenticated;
-- Execution is granted to the dedicated worker API by the subsequent
-- PFA_REFUND_SUBMISSION_WORKER_FUNCTIONS_DRAFT.sql permission boundary.

commit;
