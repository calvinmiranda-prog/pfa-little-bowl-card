-- End-to-end order RPC smoke test under the function-only API role.
-- Runs only against the disposable PostgreSQL 17 CI database.
\set ON_ERROR_STOP on
begin;

insert into public.sponsor_day_requests
  (sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values
  (date '2027-01-15','CI Test Donor','general',50000,'INR')
returning id as request_id \gset

set local role pfa_payment_api;

select private.pfa_claim_razorpay_order_attempt(
  'sponsor_day',
  :'request_id'::uuid,
  decode(repeat('ab',32),'hex'),
  100
) as claim_result \gset

select (:'claim_result'::jsonb->>'action') as claim_action \gset
\if :{?claim_action}
\else
  \echo 'claim_result missing action'
  \quit 1
\endif
\if :claim_action != claimed
  \echo 'Expected claimed, received' :claim_action
  \quit 1
\endif

select (:'claim_result'::jsonb->>'attemptId') as attempt_id \gset
select private.pfa_attach_razorpay_order(:'attempt_id'::uuid,'order_CI123456') as attach_result \gset
select (:'attach_result'::jsonb->>'action') as attach_action \gset
\if :attach_action != order_ready
  \echo 'Expected order_ready, received' :attach_action
  \quit 1
\endif

-- Same idempotency key must reuse the same persisted provider order.
select private.pfa_claim_razorpay_order_attempt(
  'sponsor_day',
  :'request_id'::uuid,
  decode(repeat('ab',32),'hex'),
  100
) as replay_result \gset
select (:'replay_result'::jsonb->>'action') as replay_action \gset
\if :replay_action != reuse_order
  \echo 'Expected reuse_order, received' :replay_action
  \quit 1
\endif

reset role;

do $$
declare
  v_request uuid;
  v_count integer;
  v_status text;
begin
  select id into v_request from public.sponsor_day_requests
   where donor_name='CI Test Donor' and sponsorship_date=date '2027-01-15';
  select count(*) into v_count
    from public.payment_transactions
   where sponsor_day_request_id=v_request
     and gateway='razorpay'
     and gateway_order_id='order_CI123456';
  if v_count <> 1 then raise exception 'Expected exactly one attached payment transaction, got %',v_count; end if;
  select payment_status into v_status from public.sponsor_day_requests where id=v_request;
  if v_status <> 'pending' then raise exception 'Expected request payment_status pending, got %',v_status; end if;
end
$$;

rollback;
