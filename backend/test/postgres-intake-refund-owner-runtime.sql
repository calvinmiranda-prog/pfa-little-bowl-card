\set ON_ERROR_STOP on

-- Seed a fresh verified payment and bearer capability after earlier tests' cleanup.
INSERT INTO public.sponsor_day_requests
  (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency)
VALUES
  ('66666666-6666-4666-8666-666666666666', DATE '2027-03-01',
   'CI Owner Runtime Donor', 'general', 25000, 'INR');

INSERT INTO public.webhook_events
  (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted)
VALUES
  ('razorpay', 'evt_owner_runtime_ci', 'order.paid', true, 'processed',
   '{"order_id":"order_owner_runtime_ci","payment_id":"pay_owner_runtime_ci","amount":25000,"currency":"INR"}');

INSERT INTO public.payment_transactions
  (id, sponsor_day_request_id, gateway, gateway_order_id, gateway_payment_id,
   gateway_event_id, amount_paise, currency, status, payment_method,
   verification_source, verified_at)
VALUES
  ('77777777-7777-4777-8777-777777777777',
   '66666666-6666-4666-8666-666666666666',
   'razorpay', 'order_owner_runtime_ci', 'pay_owner_runtime_ci', 'evt_owner_runtime_ci',
   25000, 'INR', 'verified_paid', 'online', 'gateway_webhook', now());

INSERT INTO private.pfa_donor_refund_capabilities
  (request_type, request_id, capability_hash)
VALUES
  ('sponsor_day', '66666666-6666-4666-8666-666666666666', repeat('e',64));

SET ROLE pfa_payment_api;

DO $$
DECLARE
  v_result record;
BEGIN
  SELECT * INTO v_result
    FROM private.pfa_request_full_refund_by_capability(
      repeat('e',64), (md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
    );
  IF v_result.refund_status <> 'requested'
     OR v_result.refund_amount_paise <> 25000
     OR NOT v_result.created_now THEN
    RAISE EXCEPTION 'API capability refund replay returned unexpected result: %',row_to_json(v_result);
  END IF;
END
$$;

-- Invalid bearer is deliberately indistinguishable from an unavailable request.
DO $$
BEGIN
  BEGIN
    PERFORM * FROM private.pfa_request_full_refund_by_capability(
      repeat('d',64), repeat('a',64)
    );
    RAISE EXCEPTION 'Unknown capability unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE 'PFA01' THEN
    NULL;
  END;
END
$$;

-- The API identity must not be able to bypass the capability wrapper.
DO $$
BEGIN
  IF has_function_privilege(current_user,
       'private.pfa_request_full_refund(uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'API role can execute inner refund transaction';
  END IF;
  IF has_table_privilege(current_user,
       'public.payment_transactions','SELECT')
     OR has_table_privilege(current_user,
       'public.payment_refund_requests','SELECT') THEN
    RAISE EXCEPTION 'API role has direct payment/refund table read';
  END IF;
END
$$;

RESET ROLE;
SELECT 'PFA donor refund capability execution as function-only API passed' AS result;
