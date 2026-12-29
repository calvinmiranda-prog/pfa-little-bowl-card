\set ON_ERROR_STOP on

SET ROLE pfa_payment_runtime;
SELECT * FROM private.pfa_claim_refund_submission();
RESET ROLE;

DO $$
DECLARE
  v_status text;
  v_receipt text;
  v_refund_id uuid;
  v_payment_id text;
  v_amount bigint;
  v_currency text;
  v_count integer;
BEGIN
  SELECT id, status INTO v_refund_id, v_status
    FROM public.payment_refund_requests
   WHERE payment_transaction_id = '33333333-3333-4333-8333-333333333333';
  IF v_status <> 'processing' THEN
    RAISE EXCEPTION 'Claim did not persist processing state';
  END IF;
  v_receipt := 'pfa_' || replace(v_refund_id::text, '-', '');
  IF length(v_receipt) > 40 OR v_receipt !~ '^pfa_[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'Provider receipt is not stable or within provider limit';
  END IF;
  SELECT gateway_payment_id, amount_paise, currency
    INTO v_payment_id, v_amount, v_currency
    FROM public.payment_transactions
   WHERE id = '33333333-3333-4333-8333-333333333333';
  IF v_payment_id <> 'pay_refund_ci' OR v_currency <> 'INR' OR v_amount <> 25000 THEN
    RAISE EXCEPTION 'Claim did not preserve exact payment ledger terms';
  END IF;
  SELECT count(*) INTO v_count FROM private.pfa_claim_refund_submission();
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Processing refund was claimed a second time';
  END IF;
END
$$;

SELECT 'PFA refund submission claim tests passed' AS result;
