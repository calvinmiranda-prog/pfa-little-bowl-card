-- End-to-end order RPC smoke test under the function-only API role.
-- Runs only against the disposable PostgreSQL 17 CI database.
begin;

insert into public.sponsor_day_requests
  (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values
  ('81818181-8181-4181-8181-818181818181',
   date '2027-01-15','CI Test Donor','general',50000,'INR');

set local role pfa_payment_api;

do $$
declare
  v_claim jsonb;
  v_attach jsonb;
  v_replay jsonb;
  v_attempt_id uuid;
begin
  v_claim := private.pfa_claim_razorpay_order_attempt(
    'sponsor_day',
    '81818181-8181-4181-8181-818181818181'::uuid,
    decode(md5('pfa-order-owner-runtime-smoke-1') || md5('pfa-order-owner-runtime-smoke-2'),'hex'),
    100
  );
  if v_claim->>'action' <> 'claimed' then
    raise exception 'Expected claimed, received %',v_claim;
  end if;
  v_attempt_id := (v_claim->>'attemptId')::uuid;

  v_attach := private.pfa_attach_razorpay_order(v_attempt_id,'order_CI123456');
  if v_attach->>'action' <> 'order_ready' then
    raise exception 'Expected order_ready, received %',v_attach;
  end if;

  -- Same idempotency key must reuse the same persisted provider order.
  v_replay := private.pfa_claim_razorpay_order_attempt(
    'sponsor_day',
    '81818181-8181-4181-8181-818181818181'::uuid,
    decode(md5('pfa-order-owner-runtime-smoke-1') || md5('pfa-order-owner-runtime-smoke-2'),'hex'),
    100
  );
  if v_replay->>'action' <> 'reuse_order'
     or v_replay->>'orderId' <> 'order_CI123456'
     or (v_replay->>'attemptId')::uuid <> v_attempt_id then
    raise exception 'Expected replay to reuse attached order, received %',v_replay;
  end if;
end
$$;

reset role;

do $$
declare
  v_count integer;
  v_status text;
begin
  select count(*) into v_count
    from public.payment_transactions
   where sponsor_day_request_id='81818181-8181-4181-8181-818181818181'
     and gateway='razorpay'
     and gateway_order_id='order_CI123456';
  if v_count <> 1 then
    raise exception 'Expected exactly one attached payment transaction, got %',v_count;
  end if;
  select payment_status into v_status from public.sponsor_day_requests
   where id='81818181-8181-4181-8181-818181818181';
  if v_status <> 'pending' then
    raise exception 'Expected request payment_status pending, got %',v_status;
  end if;
end
$$;

rollback;
