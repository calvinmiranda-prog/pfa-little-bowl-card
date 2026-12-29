\set ON_ERROR_STOP on

SET ROLE pfa_payment_runtime;
SELECT * FROM private.pfa_claim_refund_submission() \gset claim_
RESET ROLE;

DO $$
DECLARE
  v_status text;
  v_receipt text;
  v_payment_id text;
  v_count integer;
BEGIN
  SELECT status INTO v_status
    FROM public.payment_refund_requests
   WHERE id = :'claim_refund_request_id';
  IF v_status <> 'processing' THEN
    RAISE EXCEPTION 'Claim did not persist processing state';
  END IF;
  IF length(:'claim_provider_receipt') > 40
     OR :'claim_provider_receipt' !~ '^pfa_[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Provider receipt is not stable or within provider limit';
  END IF;
  IF :'claim_provider_payment_id' <> 'pay_refund_ci'
     OR :'claim_currency' <> 'INR'
     OR :'claim_amount_paise'::bigint <> 25000 THEN
    RAISE EXCEPTION 'Claim did not return exact payment ledger terms';
  END IF;
  SELECT count(*) INTO v_count
    FROM private.pfa_claim_refund_submission();
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Processing refund was claimed a second time';
  END IF;
END
$$;

SELECT 'PFA refund submission claim tests passed' AS result;
