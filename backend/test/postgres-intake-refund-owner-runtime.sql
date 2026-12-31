\set ON_ERROR_STOP on

-- The preceding refund request test seeds a verified payment, an existing
-- full-refund request and the matching hashed donor capability.
SET ROLE pfa_payment_api;

DO $$
DECLARE
  v_result record;
BEGIN
  SELECT * INTO v_result
    FROM private.pfa_request_full_refund_by_capability(
      repeat('c',64), repeat('a',64)
    );
  IF v_result.refund_status <> 'requested'
     OR v_result.refund_amount_paise <> 25000
     OR v_result.created_now THEN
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
