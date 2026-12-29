-- Disposable PostgreSQL CI test for full refund request creation.
\set ON_ERROR_STOP on
INSERT INTO public.sponsor_day_requests
  (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency)
VALUES
  ('44444444-4444-4444-8444-444444444444', DATE '2027-02-01',
   'CI Refund Donor', 'general', 25000, 'INR');

INSERT INTO public.webhook_events
  (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted)
VALUES
  ('razorpay', 'evt_refund_ci', 'order.paid', true, 'processed',
   '{"order_id":"order_refund_ci","payment_id":"pay_refund_ci","amount":25000,"currency":"INR"}');

INSERT INTO public.payment_transactions
  (id, sponsor_day_request_id, gateway, gateway_order_id, gateway_payment_id,
   gateway_event_id, amount_paise, currency, status, payment_method,
   verification_source, verified_at)
VALUES
  ('55555555-5555-4555-8555-555555555555',
   '44444444-4444-4444-8444-444444444444',
   'razorpay', 'order_refund_ci', 'pay_refund_ci', 'evt_refund_ci',
   25000, 'INR', 'verified_paid', 'online', 'gateway_webhook', now());

-- Owner-side fixture check of the inner transaction. The application runtime
-- must not receive EXECUTE on this payment-ID entry point.
SELECT * FROM private.pfa_request_full_refund(
  '55555555-5555-4555-8555-555555555555',
  repeat('a',64)
) \gset first_

SELECT * FROM private.pfa_request_full_refund(
  '55555555-5555-4555-8555-555555555555',
  repeat('a',64)
) \gset retry_

DO $$
DECLARE
  v_count integer;
  v_status text;
  v_amount bigint;
  v_provider_key text;
BEGIN
  SELECT count(*), max(status), max(amount_paise), max(provider_idempotency_key)
    INTO v_count, v_status, v_amount, v_provider_key
    FROM public.payment_refund_requests
   WHERE payment_transaction_id = '55555555-5555-4555-8555-555555555555';
  IF v_count <> 1 OR v_status <> 'requested' OR v_amount <> 25000
     OR v_provider_key IS NULL THEN
    RAISE EXCEPTION 'Refund request was not persisted correctly';
  END IF;
  SELECT count(*) INTO v_count FROM public.payment_refund_events
   WHERE refund_request_id = (SELECT id FROM public.payment_refund_requests
     WHERE payment_transaction_id = '55555555-5555-4555-8555-555555555555');
  IF v_count <> 1 THEN RAISE EXCEPTION 'Idempotent retry duplicated refund event'; END IF;
  SELECT count(*) INTO v_count FROM public.admin_audit_log
   WHERE action = 'payment_refund.requested'
     AND entity_type = 'payment_refund_request';
  IF v_count <> 1 THEN RAISE EXCEPTION 'Refund audit event missing or duplicated'; END IF;
  IF (SELECT status FROM public.payment_transactions
       WHERE id = '55555555-5555-4555-8555-555555555555') <> 'verified_paid' THEN
    RAISE EXCEPTION 'Request creation must not prematurely mark payment refunded';
  END IF;
END
$$;

-- Changed idempotency key cannot create a second request for the same payment.
DO $$
BEGIN
  BEGIN
    PERFORM * FROM private.pfa_request_full_refund(
      '55555555-5555-4555-8555-555555555555', repeat('b',64));
    RAISE EXCEPTION 'Changed key unexpectedly created another refund request';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'Changed key unexpectedly created another refund request' THEN RAISE; END IF;
    IF SQLERRM <> 'A refund request already exists for this payment' THEN RAISE; END IF;
  END;
END
$$;
SELECT 'PFA refund request transaction tests passed' AS result;


-- Public bearer-code resolution uses the hash-only private mapping and returns
-- the same already-created request without exposing its ID to the HTTP caller.
INSERT INTO private.pfa_donor_refund_capabilities
  (request_type, request_id, capability_hash)
VALUES
  ('sponsor_day', '44444444-4444-4444-8444-444444444444', repeat('c',64));

SET ROLE pfa_payment_runtime;
DO $$
BEGIN
  IF has_function_privilege(current_user,
       'private.pfa_request_full_refund(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Runtime role must not execute the inner payment-ID refund function';
  END IF;
  IF NOT has_function_privilege(current_user,
       'private.pfa_request_full_refund_by_capability(text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Runtime role must execute the donor-capability refund entry point';
  END IF;
END
$$;
SELECT * FROM private.pfa_request_full_refund_by_capability(
  repeat('c',64), repeat('a',64)
) \gset public_refund_

DO $$
BEGIN
  BEGIN
    PERFORM * FROM private.pfa_request_full_refund_by_capability(
      repeat('d',64), repeat('a',64));
    RAISE EXCEPTION 'Unknown donor capability unexpectedly resolved';
  EXCEPTION WHEN SQLSTATE 'PFA01' THEN
    NULL;
  END;
END
$$;
RESET ROLE;

DO $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
    FROM public.payment_refund_requests
   WHERE payment_transaction_id = '55555555-5555-4555-8555-555555555555';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Public capability route duplicated the refund request';
  END IF;
END
$$;
