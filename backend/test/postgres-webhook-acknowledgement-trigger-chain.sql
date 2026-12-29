-- End-to-end trigger-chain test: webhook function owner updates a payment,
-- invoker-rights payment triggers run, and acknowledgement SECURITY DEFINER
-- trigger executes under its isolated owner. Disposable PostgreSQL only.
\set ON_ERROR_STOP on

insert into public.sponsor_day_requests
  (id, sponsorship_date, donor_name, email, dedication_category, amount_paise, currency)
values
  ('91111111-1111-4111-8111-111111111111', date '2027-02-01',
   'CI Trigger Boundary Donor', 'ci-trigger@example.invalid', 'general', 42000, 'INR');

insert into public.communication_consents
  (sponsor_day_request_id, channel, purpose, consented, source, policy_version)
values
  ('91111111-1111-4111-8111-111111111111', 'email', 'receipt', true,
   'ci_trigger_test', 'ci-trigger-policy');

insert into public.payment_transactions
  (id, sponsor_day_request_id, gateway, gateway_order_id, amount_paise, currency, status, payment_method)
values
  ('92222222-2222-4222-8222-222222222222',
   '91111111-1111-4111-8111-111111111111',
   'razorpay', 'order_ci_trigger_owner_001', 42000, 'INR', 'pending', 'online');

insert into public.webhook_events
  (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted)
values
  ('razorpay', 'evt_ci_trigger_owner_001', 'order.paid', true, 'processed',
   '{"order_id":"order_ci_trigger_owner_001","payment_id":"pay_ci_trigger_owner_001","amount":42000,"currency":"INR"}');

set role pfa_webhook_function_owner;

update public.payment_transactions
   set gateway_payment_id = 'pay_ci_trigger_owner_001',
       gateway_event_id = 'evt_ci_trigger_owner_001',
       verification_source = 'gateway_webhook',
       verified_at = now(),
       status = 'verified_paid'
 where id = '92222222-2222-4222-8222-222222222222';

reset role;

do $$
declare
  v_ack_count integer;
  v_outbox_count integer;
  v_audit_count integer;
  v_summary text;
begin
  select count(*) into v_ack_count
    from public.acknowledgements
   where payment_transaction_id = '92222222-2222-4222-8222-222222222222';
  if v_ack_count <> 1 then
    raise exception 'Webhook-owner transition did not issue exactly one acknowledgement (count=%)', v_ack_count;
  end if;

  select count(*) into v_outbox_count
    from public.acknowledgement_delivery_outbox o
    join public.acknowledgements a on a.id = o.acknowledgement_id
   where a.payment_transaction_id = '92222222-2222-4222-8222-222222222222'
     and o.channel = 'email' and o.status = 'queued';
  if v_outbox_count <> 1 then
    raise exception 'Webhook-owner transition did not queue the explicitly consented receipt';
  end if;

  select count(*) into v_audit_count
    from public.admin_audit_log
   where action = 'acknowledgement.issued'
     and entity_id = (select id from public.acknowledgements
                       where payment_transaction_id = '92222222-2222-4222-8222-222222222222');
  if v_audit_count <> 1 then
    raise exception 'Acknowledgement SECURITY DEFINER owner did not append exactly one audit record';
  end if;

  select payment_status into v_summary
    from public.sponsor_day_requests
   where id = '91111111-1111-4111-8111-111111111111';
  if v_summary <> 'paid' then
    raise exception 'Invoker-rights request summary trigger did not update; got %', v_summary;
  end if;
end $$;

select 'Webhook-to-acknowledgement trigger chain passed under isolated roles' as result;
