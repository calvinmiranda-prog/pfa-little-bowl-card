-- CI-only acknowledgement issuance tests; disposable PostgreSQL only.
\set ON_ERROR_STOP on

-- The runtime payment-flow test creates the verified payment and explicit
-- receipt consent. Assert one acknowledgement, stable number, and one outbox.
DO $$
DECLARE
  v_payment uuid;
  v_ack_count integer;
  v_outbox_count integer;
  v_ack_number text;
BEGIN
  SELECT id INTO v_payment
    FROM public.payment_transactions
   WHERE gateway_payment_id = 'pay_ci_pfa_001';
  IF v_payment IS NULL THEN RAISE EXCEPTION 'Verified CI payment not found'; END IF;

  SELECT count(*), min(acknowledgement_number)
    INTO v_ack_count, v_ack_number
    FROM public.acknowledgements
   WHERE payment_transaction_id = v_payment;
  IF v_ack_count <> 1 OR v_ack_number !~ '^PFA-LB-[0-9]{4}-[0-9]{8}$' THEN
    RAISE EXCEPTION 'Acknowledgement was not issued exactly once with expected number';
  END IF;

  SELECT count(*) INTO v_outbox_count
    FROM public.acknowledgement_delivery_outbox o
    JOIN public.acknowledgements a ON a.id = o.acknowledgement_id
   WHERE a.payment_transaction_id = v_payment
     AND o.channel = 'email' AND o.status = 'queued';
  IF v_outbox_count <> 1 THEN
    RAISE EXCEPTION 'Explicitly consented email receipt was not queued exactly once';
  END IF;

  -- A repeated verified_paid update must not issue another acknowledgement or
  -- another delivery job.
  UPDATE public.payment_transactions SET status = 'verified_paid'
   WHERE id = v_payment;
  IF (SELECT count(*) FROM public.acknowledgements WHERE payment_transaction_id = v_payment) <> 1 THEN
    RAISE EXCEPTION 'Duplicate acknowledgement was created';
  END IF;
  IF (SELECT count(*) FROM public.acknowledgement_delivery_outbox o
      JOIN public.acknowledgements a ON a.id = o.acknowledgement_id
      WHERE a.payment_transaction_id = v_payment) <> 1 THEN
    RAISE EXCEPTION 'Duplicate delivery outbox row was created';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.admin_audit_log
     WHERE action = 'acknowledgement.issued'
       AND entity_type = 'acknowledgement'
       AND entity_id = (SELECT id FROM public.acknowledgements WHERE payment_transaction_id = v_payment)
  ) THEN RAISE EXCEPTION 'Acknowledgement issuance audit record missing'; END IF;

  RAISE NOTICE 'PFA acknowledgement issuance tests passed';
END
$$;
