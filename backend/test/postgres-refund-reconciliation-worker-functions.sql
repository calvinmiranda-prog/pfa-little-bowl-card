\set ON_ERROR_STOP on

insert into public.sponsor_day_requests
 (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values ('b1111111-1111-4111-8111-111111111111',date '2027-03-01',
        'CI Reconcile Donor','general',12500,'INR');

insert into public.webhook_events
 (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted,processed_at)
values ('razorpay','evt_ci_reconcile_capture','order.paid',true,'processed','{}'::jsonb,now());

insert into public.payment_transactions
 (id,sponsor_day_request_id,gateway,gateway_order_id,gateway_payment_id,gateway_event_id,
  amount_paise,currency,status,payment_method,verification_source,verified_at)
values ('b2222222-2222-4222-8222-222222222222',
        'b1111111-1111-4111-8111-111111111111',
        'razorpay','order_ciReconcile','pay_ciReconcile','evt_ci_reconcile_capture',
        12500,'INR','verified_paid','online','gateway_webhook',now());

insert into public.sponsor_day_requests
 (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
values ('b4444444-4444-4444-8444-444444444444',date '2027-03-02',
        'CI Deferred Donor','general',12500,'INR');

insert into public.webhook_events
 (provider,provider_event_id,event_type,signature_valid,processing_status,payload_redacted,processed_at)
values ('razorpay','evt_ci_reconcile_deferred','order.paid',true,'processed','{}'::jsonb,now());

insert into public.payment_transactions
 (id,sponsor_day_request_id,gateway,gateway_order_id,gateway_payment_id,gateway_event_id,
  amount_paise,currency,status,payment_method,verification_source,verified_at)
values ('b5555555-5555-4555-8555-555555555555',
        'b4444444-4444-4444-8444-444444444444',
        'razorpay','order_ciDeferred','pay_ciDeferred','evt_ci_reconcile_deferred',
        12500,'INR','verified_paid','online','gateway_webhook',now());

insert into public.payment_refund_requests
 (id,payment_transaction_id,request_key_hash,amount_paise,currency,refund_method,
  status,provider_idempotency_key)
values ('b3333333-3333-4333-8333-333333333333',
        'b2222222-2222-4222-8222-222222222222',repeat('b',64),
        12500,'INR','gateway','manual_review','pfa_reconcile_ci_001'),
       ('b6666666-6666-4666-8666-666666666666',
        'b5555555-5555-4555-8555-555555555555',repeat('c',64),
        12500,'INR','gateway','manual_review','pfa_reconcile_ci_002');

do $$
begin
 if has_table_privilege('pfa_refund_reconcile_worker_api','public.payment_transactions','SELECT')
    or has_table_privilege('pfa_refund_reconcile_worker_api','public.payment_transactions','UPDATE')
    or has_table_privilege('pfa_refund_reconcile_worker_api','public.payment_refund_requests','SELECT')
    or has_table_privilege('pfa_refund_reconcile_worker_api','public.payment_refund_requests','UPDATE')
    or has_table_privilege('pfa_refund_reconcile_worker_api','public.payment_refund_events','INSERT') then
   raise exception 'Reconciliation worker API has direct ledger table privileges';
 end if;
 if not has_function_privilege('pfa_refund_reconcile_worker_api',
   'private.pfa_claim_refunds_for_reconciliation(integer)','EXECUTE')
   or not has_function_privilege('pfa_refund_reconcile_worker_api',
   'private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)','EXECUTE')
   or not has_function_privilege('pfa_refund_reconcile_worker_api',
   'private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)','EXECUTE') then
   raise exception 'Reconciliation worker function grants are incomplete';
 end if;
 if has_function_privilege('pfa_payment_runtime',
   'private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)','EXECUTE')
   or has_function_privilege('pfa_refund_worker_api',
   'private.pfa_record_refund_reconciliation(uuid,uuid,text,bigint,text,text,text,uuid,text)','EXECUTE')
   or has_function_privilege('pfa_payment_runtime',
   'private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)','EXECUTE')
   or has_function_privilege('pfa_refund_worker_api',
   'private.pfa_defer_refund_reconciliation(uuid,uuid,integer,text)','EXECUTE')
   or has_function_privilege('pfa_refund_worker_api',
   'private.pfa_claim_refunds_for_reconciliation(integer)','EXECUTE') then
   raise exception 'Other runtime roles must not execute reconciliation functions';
 end if;
 if has_function_privilege('pfa_refund_reconcile_worker_api',
   'private.pfa_claim_refund_submission()','EXECUTE')
   or has_function_privilege('pfa_refund_reconcile_worker_api',
   'private.pfa_record_refund_submission_outcome(uuid,uuid,text,bigint,text,text,text,text,text)','EXECUTE') then
   raise exception 'Reconciliation API must not execute refund submission functions';
 end if;
 if pg_has_role('pfa_refund_worker_api','pfa_refund_reconcile_worker_api','MEMBER')
   or pg_has_role('pfa_refund_reconcile_worker_api','pfa_refund_worker_api','MEMBER')
   or pg_has_role('pfa_refund_worker_api','pfa_refund_worker_function_owner','MEMBER')
   or pg_has_role('pfa_refund_reconcile_worker_api','pfa_refund_reconcile_function_owner','MEMBER')
   or pg_has_role('pfa_refund_worker_api','pfa_refund_reconcile_function_owner','MEMBER')
   or pg_has_role('pfa_refund_reconcile_worker_api','pfa_refund_worker_function_owner','MEMBER') then
   raise exception 'Refund worker API roles must not inherit each other or either function-owner role';
 end if;
end $$;

set role pfa_refund_reconcile_worker_api;
create temporary table ci_reconcile_claim as
select * from private.pfa_claim_refunds_for_reconciliation(10);
do $ci$
begin
 if not exists (
      select 1 from ci_reconcile_claim
       where refund_request_id='b3333333-3333-4333-8333-333333333333'
         and claim_token is not null
    ) then
   raise exception 'Reconciliation claim did not return one fenced candidate';
 end if;
end $ci$;
select private.pfa_record_refund_reconciliation(
 'b3333333-3333-4333-8333-333333333333',
 'b2222222-2222-4222-8222-222222222222',
 'pay_ciReconcile',12500,'INR','rfnd_ciReconcile','processed',(select claim_token from ci_reconcile_claim where refund_request_id='b3333333-3333-4333-8333-333333333333'),null
) as final_status \gset
reset role;

-- An expired worker token must not be able to finalise after a newer claim.
do $ci$
begin
  begin
    perform private.pfa_record_refund_reconciliation(
      'b3333333-3333-4333-8333-333333333333',
      'b2222222-2222-4222-8222-222222222222',
      'pay_ciReconcile',12500,'INR','rfnd_ciReconcile','processed',
      gen_random_uuid(),null
    );
    raise exception 'Stale claim token was accepted';
  exception when others then
    if sqlerrm = 'Stale claim token was accepted' then raise; end if;
  end;
end $ci$;

select 1 / case when :'final_status'='succeeded' then 1 else 0 end as final_status_assertion;

do $$
begin
 if (select status from public.payment_refund_requests
      where id='b3333333-3333-4333-8333-333333333333') <> 'succeeded'
    or (select status from public.payment_transactions
      where id='b2222222-2222-4222-8222-222222222222') <> 'refunded' then
   raise exception 'Provider-confirmed reconciliation did not atomically finalise both ledgers';
 end if;
 if (select count(*) from public.payment_refund_events
      where refund_request_id='b3333333-3333-4333-8333-333333333333'
        and event_type='provider_succeeded') <> 1 then
   raise exception 'Reconciliation did not append exactly one provider success event';
 end if;
end $$;

-- The worker can defer a still-fenced unresolved refund without direct table access.
set role pfa_refund_reconcile_worker_api;
select private.pfa_defer_refund_reconciliation(
 'b6666666-6666-4666-8666-666666666666',
 (select claim_token from ci_reconcile_claim
   where refund_request_id='b6666666-6666-4666-8666-666666666666'),
 900,'not_found'
) as deferred_result \gset
reset role;
select 1 / case when :'deferred_result'='t' then 1 else 0 end as deferred_assertion;
do $ci$
begin
 if (select reconciliation_claim_token from public.payment_refund_requests
      where id='b6666666-6666-4666-8666-666666666666') is not null
    or (select reconciliation_claimed_at from public.payment_refund_requests
      where id='b6666666-6666-4666-8666-666666666666')
       < clock_timestamp() - interval '15 minutes' + interval '14 minutes 59 seconds' then
   raise exception 'Deferral did not release the claim with the requested retry delay';
 end if;
end $ci$;

-- A second claim cannot acquire the still-leased row after finalisation.
do $ci$
begin
 if exists(
   select 1 from private.pfa_claim_refunds_for_reconciliation(10)
    where refund_request_id='b3333333-3333-4333-8333-333333333333'
 ) then
   raise exception 'Completed reconciliation was unexpectedly reclaimed';
 end if;
end $ci$;

select 'Isolated refund reconciliation function tests passed' as result;
