-- Exercise the complete simulated payment persistence flow under SET ROLE.
-- Runs only in the disposable GitHub Actions PostgreSQL database.
-- No real Razorpay request or PFA production data is involved.

INSERT INTO public.sponsor_day_requests
  (id, sponsorship_date, donor_name, email, dedication_category, amount_paise, currency)
VALUES
  ('11111111-1111-4111-8111-111111111111', DATE '2027-01-15',
   'CI Test Donor', 'ci-donor@example.invalid', 'general', 50000, 'INR');

INSERT INTO public.communication_consents
  (sponsor_day_request_id, channel, purpose, consented, source, policy_version)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'email', 'receipt', true,
   'ci_test', 'ci-policy-v1');

SET ROLE pfa_payment_runtime;

-- Claim the payment ledger row. Its invoker-rights triggers must be able to
-- validate request terms and update only the request payment-status summary.
INSERT INTO public.payment_transactions
  (sponsor_day_request_id, gateway, amount_paise, currency, status, payment_method)
VALUES
  ('11111111-1111-4111-8111-111111111111',
   'razorpay', 50000, 'INR', 'created', 'online')
RETURNING id AS payment_id \gset

-- Persist the durable idempotency attempt and exercise its match trigger.
INSERT INTO public.payment_order_attempts
  (request_type, request_id, idempotency_key_hash,
   payment_transaction_id, amount_paise, currency, provider_receipt, state)
VALUES
  ('sponsor_day', '11111111-1111-4111-8111-111111111111',
   decode(repeat('a', 64), 'hex'),
   :'payment_id', 50000, 'INR', 'ci_pfa_runtime_flow_001', 'creating')
RETURNING id AS attempt_id \gset

-- Simulate a provider order being persisted after an external provider call.
UPDATE public.payment_transactions
   SET gateway_order_id = 'order_ci_pfa_001', status = 'pending'
 WHERE id = :'payment_id';

UPDATE public.payment_order_attempts
   SET provider_order_id = 'order_ci_pfa_001', state = 'created'
 WHERE id = :'attempt_id';

-- The event is marked processed before the ledger transition, as required by
-- the v4 invoker-rights trigger which validates webhook evidence.
INSERT INTO public.webhook_events
  (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted)
VALUES
  ('razorpay', 'evt_ci_pfa_001', 'order.paid', true, 'received',
   '{"order_id":"order_ci_pfa_001","payment_id":"pay_ci_pfa_001","amount":50000,"currency":"INR"}');

UPDATE public.webhook_events
   SET processing_status = 'processed', processed_at = now()
 WHERE provider = 'razorpay' AND provider_event_id = 'evt_ci_pfa_001';

UPDATE public.payment_transactions
   SET gateway_payment_id = 'pay_ci_pfa_001',
       gateway_event_id = 'evt_ci_pfa_001',
       status = 'verified_paid',
       verification_source = 'gateway_webhook',
       verified_at = now()
 WHERE id = :'payment_id';

UPDATE public.payment_order_attempts
   SET state = 'completed', reconciled_at = now(), updated_at = now()
 WHERE id = :'attempt_id';


-- Exercise the webhook conflict-incident path: the runtime can append a
-- redacted incident detail to the event and insert one restricted incident
-- record, but it still cannot read donor fields or access staff/audit tables.
INSERT INTO public.webhook_events
  (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted)
VALUES
  ('razorpay', 'evt_ci_conflict_001', 'order.paid', true, 'received',
   '{"order_id":"order_ci_pfa_001","payment_id":"pay_ci_conflict_001","amount":50000,"currency":"INR"}');

UPDATE public.webhook_events
   SET processing_status = 'rejected',
       payload_redacted = payload_redacted || '{"incident_type":"conflicting_captured_payment_id","reconciliation_required":true}'::jsonb,
       processed_at = now()
 WHERE provider = 'razorpay' AND provider_event_id = 'evt_ci_conflict_001';

DO $$
BEGIN
  IF (SELECT payload_redacted->>'incident_type'
        FROM public.webhook_events
       WHERE provider = 'razorpay' AND provider_event_id = 'evt_ci_conflict_001')
     <> 'conflicting_captured_payment_id' THEN
    RAISE EXCEPTION 'Runtime could not read/write the required redacted incident payload';
  END IF;
END
$$;

INSERT INTO public.payment_reconciliation_incidents
  (provider, provider_event_id, payment_transaction_id, gateway_order_id,
   original_gateway_payment_id, conflicting_gateway_payment_id,
   amount_paise, currency, incident_type)
VALUES
  ('razorpay', 'evt_ci_conflict_001', :'payment_id', 'order_ci_pfa_001',
   'pay_ci_pfa_001', 'pay_ci_conflict_001', 50000, 'INR',
   'conflicting_captured_payment_id');

-- Runtime role must not be able to read donor PII or change the amount.
DO $$
BEGIN
  BEGIN
    PERFORM donor_name FROM public.sponsor_day_requests
     WHERE id = '11111111-1111-4111-8111-111111111111';
    RAISE EXCEPTION 'Runtime role unexpectedly read donor_name';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE public.sponsor_day_requests SET amount_paise = 1
     WHERE id = '11111111-1111-4111-8111-111111111111';
    RAISE EXCEPTION 'Runtime role unexpectedly changed donation amount';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$$;

-- The runtime identity intentionally cannot read the request's payment_status
-- summary. Reset role; the database owner verifies the trigger result below.
RESET ROLE;

SELECT 1 / CASE WHEN (
  SELECT payment_status = 'paid'
  FROM public.sponsor_day_requests
  WHERE id = '11111111-1111-4111-8111-111111111111'
) THEN 1 ELSE 0 END AS request_payment_status_assertion;

SELECT 1 / CASE WHEN (
  SELECT status = 'verified_paid'
  FROM public.payment_transactions
  WHERE id = :'payment_id'
) THEN 1 ELSE 0 END AS payment_ledger_assertion;

SELECT 1 / CASE WHEN (
  SELECT state = 'completed'
  FROM public.payment_order_attempts
  WHERE id = :'attempt_id'
) THEN 1 ELSE 0 END AS order_attempt_assertion;

SELECT 1 / CASE WHEN (
  SELECT count(*) = 1
  FROM public.payment_reconciliation_incidents
  WHERE provider_event_id = 'evt_ci_conflict_001'
) THEN 1 ELSE 0 END AS reconciliation_incident_assertion;

SELECT 'PFA runtime payment flow passed under restricted role' AS result;
