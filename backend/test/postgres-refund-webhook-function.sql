\set ON_ERROR_STOP on

-- Disposable PostgreSQL 17: refund webhook reconciliation through execute-only API role.
insert into public.sponsor_day_requests
 (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values
 ('a1111111-1111-4111-8111-111111111111',date '2027-02-04','CI Refund Donor','general',12500,'INR');

insert into public.webhook_events
 (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted,processed_at)
values ('razorpay','evt_ci_refund_capture','order.paid',true,'processed','{}'::jsonb,now());

insert into public.payment_transactions
 (id,sponsor_day_request_id,gateway,gateway_order_id,gateway_payment_id,gateway_event_id,
  amount_paise,currency,status,payment_method,verification_source,verified_at)
values
 ('a2222222-2222-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111',
  'razorpay','order_ciRefund001','pay_ciRefund001','evt_ci_refund_capture',
  12500,'INR','verified_paid','online','gateway_webhook',now());

insert into public.payment_refund_requests
 (id,payment_transaction_id,request_key_hash,amount_paise,currency,refund_method,status,provider_idempotency_key)
values
 ('a3333333-3333-4333-8333-333333333333','a2222222-2222-4222-8222-222222222222',
  repeat('a',64),12500,'INR','gateway','processing','pfa_refund_ci_001');

insert into public.sponsor_day_requests
 (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values
 ('a4444444-4444-4444-8444-444444444444',date '2027-02-05','CI Pending Refund','general',9000,'INR');

insert into public.webhook_events
 (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted,processed_at)
values ('razorpay','evt_ci_refund_capture2','order.paid',true,'processed','{}'::jsonb,now());

insert into public.payment_transactions
 (id,sponsor_day_request_id,gateway,gateway_order_id,gateway_payment_id,gateway_event_id,
  amount_paise,currency,status,payment_method,verification_source,verified_at)
values
 ('a5555555-5555-4555-8555-555555555555','a4444444-4444-4444-8444-444444444444',
  'razorpay','order_ciRefund002','pay_ciRefund002','evt_ci_refund_capture2',
  9000,'INR','verified_paid','online','gateway_webhook',now());

insert into public.payment_refund_requests
 (id,payment_transaction_id,request_key_hash,amount_paise,currency,refund_method,status,provider_idempotency_key)
values
 ('a6666666-6666-4666-8666-666666666666','a5555555-5555-4555-8555-555555555555',
  repeat('b',64),9000,'INR','gateway','processing','pfa_refund_ci_002');

do $$
begin
 if pg_catalog.has_table_privilege('pfa_webhook_api_test','public.payment_refund_requests','SELECT')
    or pg_catalog.has_table_privilege('pfa_webhook_api_test','public.payment_refund_events','INSERT') then
   raise exception 'Webhook API role has direct refund table privileges';
 end if;
 if not pg_catalog.has_function_privilege(
  'pfa_webhook_api_test',
  'private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)','EXECUTE') then
   raise exception 'Webhook API role lacks refund function EXECUTE';
 end if;
end $$;

set role pfa_webhook_api_test;
select private.pfa_process_razorpay_refund_event(
 'evt_ci_refund_success','refund.processed','rfnd_ciRefund001','pay_ciRefund001',12500,'INR','processed',null
) as success_result \gset
select 1 / case when :'success_result'::jsonb->>'action'='processed' then 1 else 0 end as success_assertion;

select private.pfa_process_razorpay_refund_event(
 'evt_ci_refund_success','refund.processed','rfnd_ciRefund001','pay_ciRefund001',12500,'INR','processed',null
) as duplicate_result \gset
select 1 / case when :'duplicate_result'::jsonb->>'action'='duplicate' then 1 else 0 end as duplicate_assertion;

select private.pfa_process_razorpay_refund_event(
 'evt_ci_refund_pending','refund.created','rfnd_ciRefund002','pay_ciRefund002',9000,'INR','pending',null
) as pending_result \gset
select 1 / case when :'pending_result'::jsonb->>'action'='provider_pending' then 1 else 0 end as pending_assertion;

select private.pfa_process_razorpay_refund_event(
 'evt_ci_refund_failed','refund.failed','rfnd_ciRefund002','pay_ciRefund002',9000,'INR','failed','BAD_REQUEST'
) as failed_result \gset
select 1 / case when :'failed_result'::jsonb->>'action'='provider_failed' then 1 else 0 end as failed_assertion;
reset role;

do $$
begin
 if (select status from public.payment_refund_requests where id='a3333333-3333-4333-8333-333333333333') <> 'succeeded'
    or (select status from public.payment_transactions where id='a2222222-2222-4222-8222-222222222222') <> 'refunded' then
   raise exception 'Provider-confirmed refund did not finalise both ledgers';
 end if;
 if (select count(*) from public.payment_refund_events where refund_request_id='a3333333-3333-4333-8333-333333333333') <> 1 then
   raise exception 'Successful refund did not append exactly one event';
 end if;
 if (select status from public.payment_refund_requests where id='a6666666-6666-4666-8666-666666666666') <> 'manual_review'
    or (select status from public.payment_transactions where id='a5555555-5555-4555-8555-555555555555') <> 'verified_paid' then
   raise exception 'Provider failure incorrectly closed donor refund obligation or changed payment';
 end if;
 if (select processing_status from public.webhook_events where provider_event_id='evt_ci_refund_failed') <> 'processed' then
   raise exception 'Provider failure event was not processed into manual review';
 end if;
end $$;

select 'Razorpay refund webhook function integration tests passed' as result;
