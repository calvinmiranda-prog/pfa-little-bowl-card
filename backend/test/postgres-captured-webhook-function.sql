\set ON_ERROR_STOP on

-- End-to-end captured webhook function test through an execute-only API role.
-- Disposable PostgreSQL 17 only.
insert into public.sponsor_day_requests
 (id,sponsorship_date,donor_name,email,dedication_category,amount_paise,currency)
values
 ('93333333-3333-4333-8333-333333333333',date '2027-02-03',
  'CI Captured Webhook Donor','ci-capture@example.invalid','general',12500,'INR');

insert into public.communication_consents
 (sponsor_day_request_id,channel,purpose,consented,source,policy_version)
values
 ('93333333-3333-4333-8333-333333333333','email','receipt',true,
  'ci_captured_webhook','ci-policy');

insert into public.payment_transactions
 (id,sponsor_day_request_id,gateway,gateway_order_id,amount_paise,currency,status,payment_method)
values
 ('94444444-4444-4444-8444-444444444444',
  '93333333-3333-4333-8333-333333333333','razorpay',
  'order_ciCaptured001',12500,'INR','pending','online');

insert into public.payment_order_attempts
 (request_type,request_id,idempotency_key_hash,payment_transaction_id,
  amount_paise,currency,provider_receipt,provider_order_id,state)
values
 ('sponsor_day','93333333-3333-4333-8333-333333333333',
  decode(repeat('d',64),'hex'),'94444444-4444-4444-8444-444444444444',
  12500,'INR','ci_capture_receipt_001','order_ciCaptured001','created');

-- The API identity must have EXECUTE but no direct table or sequence access.
do $$
begin
 if pg_catalog.pg_has_role('pfa_webhook_api_test','pfa_payment_runtime','MEMBER')
    or pg_catalog.pg_has_role('pfa_webhook_api_test','pfa_webhook_function_owner','MEMBER') then
   raise exception 'API test identity unexpectedly inherits a database role';
 end if;
 if pg_catalog.has_table_privilege('pfa_webhook_api_test','public.payment_transactions','SELECT')
    or pg_catalog.has_table_privilege('pfa_webhook_api_test','public.payment_transactions','UPDATE')
    or pg_catalog.has_table_privilege('pfa_webhook_api_test','public.webhook_events','INSERT')
    or pg_catalog.has_sequence_privilege('pfa_webhook_api_test','private.pfa_acknowledgement_number_seq','USAGE') then
   raise exception 'Webhook API identity has direct table or sequence privileges';
 end if;
 if not pg_catalog.has_function_privilege(
   'pfa_webhook_api_test',
   'private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)','EXECUTE') then
   raise exception 'Webhook API identity lacks captured function EXECUTE';
 end if;
end $$;

-- Checkout verification uses the same execute-only API identity and
-- returns only the stored order/amount/currency/state, not table access.
do $check$
begin
 if pg_catalog.has_table_privilege('pfa_webhook_api_test',
      'public.payment_transactions','SELECT') then
   raise exception 'Checkout API identity unexpectedly has direct payment SELECT';
 end if;
 if not pg_catalog.has_function_privilege(
      'pfa_webhook_api_test',
      'private.pfa_get_razorpay_checkout_verification(uuid)','EXECUTE') then
   raise exception 'Checkout API identity lacks verification function EXECUTE';
 end if;
end $check$;

set role pfa_webhook_api_test;
select private.pfa_get_razorpay_checkout_verification(
 '94444444-4444-4444-8444-444444444444'
) as verification_result \gset
select 1 / case when :'verification_result'::jsonb->>'found'='true'
  and :'verification_result'::jsonb->>'orderId'='order_ciCaptured001'
  and (:'verification_result'::jsonb->>'amountPaise')::bigint=12500
  and :'verification_result'::jsonb->>'currency'='INR'
  and :'verification_result'::jsonb->>'status'='pending'
  then 1 else 0 end as checkout_verification_lookup_assertion;
select private.pfa_get_razorpay_checkout_verification(
 '97777777-7777-4777-8777-777777777777'
) as missing_verification_result \gset
select 1 / case when :'missing_verification_result'::jsonb->>'found'='false'
  then 1 else 0 end as missing_checkout_record_assertion;
reset role;

set role pfa_webhook_api_test;
select private.pfa_process_razorpay_captured_payment(
 'evt_ci_capture_001','order_ciCaptured001','pay_ciCaptured001',12500,'INR'
) as first_result \gset
select 1 / case when :'first_result'::jsonb->>'action'='processed' then 1 else 0 end
 as captured_result_assertion;

-- Exact replay is deduplicated and cannot reissue an acknowledgement.
select private.pfa_process_razorpay_captured_payment(
 'evt_ci_capture_001','order_ciCaptured001','pay_ciCaptured001',12500,'INR'
) as duplicate_result \gset
select 1 / case when :'duplicate_result'::jsonb->>'action'='duplicate' then 1 else 0 end
 as duplicate_event_assertion;

-- A distinct event with a mismatched amount is rejected and cannot alter the
-- already-verified ledger.
select private.pfa_process_razorpay_captured_payment(
 'evt_ci_capture_amount','order_ciCaptured001','pay_ciCaptured001',12501,'INR'
) as mismatch_result \gset
select 1 / case when :'mismatch_result'::jsonb->>'action'='amount_mismatch' then 1 else 0 end
 as amount_mismatch_assertion;

-- A second captured payment ID for the same already-paid order is an incident;
-- the original payment ID remains authoritative.
select private.pfa_process_razorpay_captured_payment(
 'evt_ci_capture_conflict','order_ciCaptured001','pay_ciConflict001',12500,'INR'
) as conflict_result \gset
select 1 / case when :'conflict_result'::jsonb->>'action'='conflicting_payment' then 1 else 0 end
 as conflicting_capture_assertion;
reset role;

do $$
begin
 if (select status from public.payment_transactions
      where id='94444444-4444-4444-8444-444444444444') <> 'verified_paid'
    or (select gateway_payment_id from public.payment_transactions
      where id='94444444-4444-4444-8444-444444444444') <> 'pay_ciCaptured001' then
   raise exception 'Captured ledger did not preserve the authoritative payment';
 end if;
 if (select state from public.payment_order_attempts
      where payment_transaction_id='94444444-4444-4444-8444-444444444444') <> 'completed' then
   raise exception 'Matching order attempt was not completed';
 end if;
 if (select payment_status from public.sponsor_day_requests
      where id='93333333-3333-4333-8333-333333333333') <> 'paid' then
   raise exception 'Request payment summary trigger did not complete';
 end if;
 if (select count(*) from public.acknowledgements
      where payment_transaction_id='94444444-4444-4444-8444-444444444444') <> 1 then
   raise exception 'Captured webhook did not issue exactly one acknowledgement';
 end if;
 if (select processing_status from public.webhook_events
      where provider='razorpay' and provider_event_id='evt_ci_capture_amount') <> 'rejected' then
   raise exception 'Amount mismatch event was not rejected';
 end if;
 if (select count(*) from public.payment_reconciliation_incidents
      where provider_event_id='evt_ci_capture_conflict'
        and conflicting_gateway_payment_id='pay_ciConflict001') <> 1 then
   raise exception 'Conflicting capture did not create exactly one incident';
 end if;
end $$;

-- Terminal failed payment cannot be revived. Its event is recorded rejected.
insert into public.flexible_donation_requests
 (id,donor_name,amount_paise,currency)
values
 ('95555555-5555-4555-8555-555555555555','CI Terminal Donor',9000,'INR');
insert into public.payment_transactions
 (id,flexible_donation_request_id,gateway,gateway_order_id,amount_paise,currency,status,payment_method)
values
 ('96666666-6666-4666-8666-666666666666',
  '95555555-5555-4555-8555-555555555555','razorpay',
  'order_ciTerminal001',9000,'INR','failed','online');

set role pfa_webhook_api_test;
select private.pfa_process_razorpay_captured_payment(
 'evt_ci_terminal_001','order_ciTerminal001','pay_ciTerminal001',9000,'INR'
) as terminal_result \gset
select 1 / case when :'terminal_result'::jsonb->>'action'='state_rejected' then 1 else 0 end
 as terminal_state_assertion;
reset role;

do $$
begin
 if (select status from public.payment_transactions
      where id='96666666-6666-4666-8666-666666666666') <> 'failed' then
   raise exception 'Terminal failed payment was revived';
 end if;
 if (select processing_status from public.webhook_events
      where provider_event_id='evt_ci_terminal_001') <> 'rejected' then
   raise exception 'Terminal-state webhook was not rejected';
 end if;
end $$;

select 'Captured Razorpay webhook function integration tests passed' as result;
