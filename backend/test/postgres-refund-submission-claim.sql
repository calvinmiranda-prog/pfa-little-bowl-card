\set ON_ERROR_STOP on

SET ROLE pfa_refund_worker_api;
SELECT * FROM private.pfa_claim_refund_submission();
RESET ROLE;

-- The test fixture contains exactly one eligible refund for this payment.
SELECT id AS refund_id
  FROM public.payment_refund_requests
 WHERE payment_transaction_id = '55555555-5555-4555-8555-555555555555'
 \gset

SET ROLE pfa_refund_worker_api;
SELECT * FROM private.pfa_record_refund_submission_outcome(
  :'refund_id'::uuid,
  '55555555-5555-4555-8555-555555555555'::uuid,
  'pay_refund_ci',
  25000,
  'INR',
  'provider_response',
  'rfnd_refundci',
  'pending',
  NULL
);
RESET ROLE;

DO $$
DECLARE
  v_status text;
  v_payment_status text;
  v_refund_id uuid;
  v_count integer;
BEGIN
  SELECT id, status INTO v_refund_id, v_status
    FROM public.payment_refund_requests
   WHERE payment_transaction_id = '55555555-5555-4555-8555-555555555555';
  IF v_status <> 'provider_pending' THEN
    RAISE EXCEPTION 'Provider response did not persist pending refund state';
  END IF;

  SELECT status INTO v_payment_status
    FROM public.payment_transactions
   WHERE id = '55555555-5555-4555-8555-555555555555';
  IF v_payment_status = 'refunded' THEN
    RAISE EXCEPTION 'Submission response must not finalise payment as refunded';
  END IF;

  SELECT count(*) INTO v_count
    FROM public.payment_refund_events
   WHERE refund_request_id = v_refund_id
     AND event_type = 'provider_submitted';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one redacted provider submission event';
  END IF;

  IF has_table_privilege('pfa_refund_worker_api', 'public.payment_transactions', 'SELECT')
     OR has_table_privilege('pfa_refund_worker_api', 'public.payment_refund_requests', 'SELECT')
     OR has_table_privilege('pfa_refund_worker_api', 'public.payment_refund_requests', 'UPDATE')
     OR has_table_privilege('pfa_refund_worker_api', 'public.payment_refund_events', 'INSERT') THEN
    RAISE EXCEPTION 'Refund worker API must not have direct ledger table privileges';
  END IF;
  IF NOT has_function_privilege('pfa_refund_worker_api',
       'private.pfa_claim_refund_submission()', 'EXECUTE')
     OR NOT has_function_privilege('pfa_refund_worker_api',
       'private.pfa_record_refund_submission_outcome(uuid,uuid,text,bigint,text,text,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Refund worker API function grants are incomplete';
  END IF;
  IF has_function_privilege('pfa_payment_runtime',
       'private.pfa_claim_refund_submission()', 'EXECUTE') THEN
    RAISE EXCEPTION 'General payment runtime must not claim refunds';
  END IF;
  IF pg_has_role('pfa_refund_worker_api', 'pfa_refund_worker_function_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Refund submission API must not inherit function-owner privileges';
  END IF;
END
$$;

SELECT 'PFA isolated refund submission function tests passed' AS result;
