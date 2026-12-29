-- CI-only tests; run only in disposable PostgreSQL fixture.
\set ON_ERROR_STOP on
DO $$
DECLARE
  v_finance uuid := gen_random_uuid();
  v_support uuid := gen_random_uuid();
  v_request uuid := gen_random_uuid();
  v_payment uuid := gen_random_uuid();
  v_incident uuid := gen_random_uuid();
  v_count integer;
BEGIN
  INSERT INTO auth.users(id) VALUES (v_finance), (v_support);
  INSERT INTO public.admin_profiles(user_id, display_name, role, is_active)
  VALUES (v_finance, 'CI Finance', 'finance', true),
         (v_support, 'CI Support', 'support', true);
  INSERT INTO public.sponsor_day_requests
    (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency)
  VALUES (v_request, CURRENT_DATE, 'CI Staff Test', 'general', 125000, 'INR');
  INSERT INTO public.webhook_events
    (provider, provider_event_id, event_type, signature_valid, processing_status)
  VALUES ('razorpay', 'evt_staff_test', 'order.paid', true, 'processed');
  INSERT INTO public.payment_transactions
    (id, sponsor_day_request_id, gateway, gateway_order_id, gateway_payment_id,
     gateway_event_id, amount_paise, currency, status, payment_method,
     verification_source, verified_at)
  VALUES (v_payment, v_request, 'razorpay', 'order_staff_test', 'pay_staff_original',
          'evt_staff_test', 125000, 'INR', 'verified_paid', 'online',
          'gateway_webhook', now());
  INSERT INTO public.payment_reconciliation_incidents
    (id, provider, provider_event_id, payment_transaction_id, gateway_order_id,
     original_gateway_payment_id, conflicting_gateway_payment_id,
     amount_paise, currency, incident_type)
  VALUES (v_incident, 'razorpay', 'evt_staff_conflict', v_payment, 'order_staff_test',
          'pay_staff_original', 'pay_staff_conflict', 125000, 'INR',
          'conflicting_captured_payment_id');

  PERFORM set_config('request.jwt.claim.sub', v_support::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM public.payment_reconciliation_incidents;
  IF v_count <> 0 THEN RAISE EXCEPTION 'Support role unexpectedly read incidents'; END IF;
  BEGIN
    PERFORM * FROM private.pfa_resolve_reconciliation_incident(v_incident, 'Reviewed conflict and reconciled');
    RAISE EXCEPTION 'Support role unexpectedly resolved incident';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Support role unexpectedly resolved incident' THEN RAISE; END IF;
  END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claim.sub', v_finance::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_count FROM public.payment_reconciliation_incidents WHERE id = v_incident;
  IF v_count <> 1 THEN RAISE EXCEPTION 'Finance role cannot read incident'; END IF;
  BEGIN
    UPDATE public.payment_reconciliation_incidents SET status = 'resolved' WHERE id = v_incident;
    RAISE EXCEPTION 'Direct incident UPDATE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM * FROM private.pfa_resolve_reconciliation_incident(
    v_incident, 'Confirmed duplicate capture; escalated for separate refund review.'
  );
  RESET ROLE;

  SELECT count(*) INTO v_count FROM public.payment_reconciliation_incidents
   WHERE id = v_incident AND status = 'resolved' AND resolved_by = v_finance
     AND resolved_at IS NOT NULL AND resolution_note LIKE 'Confirmed duplicate%';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Incident resolution was not persisted'; END IF;
  SELECT count(*) INTO v_count FROM public.admin_audit_log
   WHERE actor_user_id = v_finance
     AND action = 'payment_reconciliation_incident.resolved'
     AND entity_type = 'payment_reconciliation_incident'
     AND entity_id = v_incident
     AND before_snapshot->>'status' = 'open'
     AND after_snapshot->>'status' = 'resolved';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Before/after audit record missing'; END IF;

  PERFORM set_config('request.jwt.claim.sub', v_finance::text, true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM * FROM private.pfa_resolve_reconciliation_incident(v_incident, 'Second resolution must be blocked');
    RAISE EXCEPTION 'Already-resolved incident was resolved twice';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Already-resolved incident was resolved twice' THEN RAISE; END IF;
  END;
  RESET ROLE;
  RAISE NOTICE 'PFA staff reconciliation workflow tests passed';
END
$$;
