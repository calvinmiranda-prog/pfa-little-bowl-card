-- Exercise the complete simulated payment persistence flow under SET ROLE.
-- Runs only in the disposable GitHub Actions PostgreSQL database.
-- No real Razorpay request or PFA production data is involved.

INSERT INTO public.sponsor_day_requests
  (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency)
VALUES
  ('11111111-1111-4111-8111-111111111111', DATE '2027-01-15',
   'CI Test Donor', 'general', 50000, 'INR');

SET ROLE pfa_payment_runtime;

-- Claim the payment ledger row. Its invoker-rights triggers must be able to
-- validate request terms and update only the request payment-status summary.
INSERT INTO public.payment_transactions
  (id, sponsor_day_request_id, gateway, amount_paise, currency, status, payment_method)
VALUES
  ('22222222-2222-4222-8222-222222222222',
   '11111111-1111-4111-8111-111111111111',
   'razorpay', 50000, 'INR', 'created', 'online');

-- Persist the durable idempotency attempt and exercise its match trigger.
INSERT INTO public.payment_order_attempts
  (id, request_type, request_id, idempotency_key_hash,
   payment_transaction_id, amount_paise, currency, provider_receipt, state)
VALUES
  ('33333333-3333-4333-8333-333333333333',
   'sponsor_day', '11111111-1111-4111-8111-111111111111',
   decode(repeat('a', 64), 'hex'),
   '22222222-2222-4222-8222-222222222222',
   50000, 'INR', 'ci_pfa_runtime_flow_001', 'creating');

-- Simulate a provider order being persisted after an external provider call.
UPDATE public.payment_transactions
   SET gateway_order_id = 'order_ci_pfa_001', status = 'pending'
 WHERE id = '22222222-2222-4222-8222-222222222222';

UPDATE public.payment_order_attempts
   SET provider_order_id = 'order_ci_pfa_001', state = 'created'
 WHERE id = '33333333-3333-4333-8333-333333333333';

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
 WHERE id = '22222222-2222-4222-8222-222222222222';

UPDATE public.payment_order_attempts
   SET state = 'completed', reconciled_at = now(), updated_at = now()
 WHERE id = '33333333-3333-4333-8333-333333333333';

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

-- Validate the persisted status through the only request column exposed to
-- the runtime identity, then reset role for owner-side assertions/cleanup.
SELECT payment_status
  FROM public.sponsor_day_requests
 WHERE id = '11111111-1111-4111-8111-111111111111';

RESET ROLE;

DO $$
BEGIN
  IF (SELECT payment_status FROM public.sponsor_day_requests
       WHERE id = '11111111-1111-4111-8111-111111111111') <> 'paid' THEN
    RAISE EXCEPTION 'Payment summary trigger did not set request status to paid';
  END IF;
  IF (SELECT status FROM public.payment_transactions
       WHERE id = '22222222-2222-4222-8222-222222222222') <> 'verified_paid' THEN
    RAISE EXCEPTION 'Payment ledger did not reach verified_paid';
  END IF;
  IF (SELECT state FROM public.payment_order_attempts
       WHERE id = '33333333-3333-4333-8333-333333333333') <> 'completed' THEN
    RAISE EXCEPTION 'Order attempt did not reach completed';
  END IF;
END
$$;

SELECT 'PFA runtime payment flow passed under restricted role' AS result;
