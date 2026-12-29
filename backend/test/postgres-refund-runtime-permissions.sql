\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'status', 'UPDATE')
     OR NOT has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'provider_refund_id', 'UPDATE')
     OR NOT has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'provider_failure_code', 'UPDATE') THEN
    RAISE EXCEPTION 'Refund webhook runtime update privileges are incomplete';
  END IF;
  IF NOT has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'amount_paise', 'SELECT')
     OR NOT has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'provider_idempotency_key', 'SELECT') THEN
    RAISE EXCEPTION 'Refund runtime cannot read required non-PII ledger fields';
  END IF;
  IF has_column_privilege('pfa_payment_runtime', 'public.payment_refund_requests', 'request_key_hash', 'SELECT') THEN
    RAISE EXCEPTION 'Refund runtime must not read request key hashes';
  END IF;
  IF NOT has_table_privilege('pfa_payment_runtime', 'public.payment_refund_events', 'INSERT')
     OR has_table_privilege('pfa_payment_runtime', 'public.payment_refund_events', 'UPDATE')
     OR has_table_privilege('pfa_payment_runtime', 'public.payment_refund_events', 'DELETE') THEN
    RAISE EXCEPTION 'Refund event permissions must be insert-only';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'payment_refund_requests'
       AND policyname = 'pfa_payment_runtime_refund_select'
       AND 'pfa_payment_runtime' = ANY(roles)
  ) THEN
    RAISE EXCEPTION 'Refund request SELECT RLS policy missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'payment_refund_events'
       AND policyname = 'pfa_payment_runtime_refund_event_insert'
       AND 'pfa_payment_runtime' = ANY(roles)
  ) THEN
    RAISE EXCEPTION 'Refund event INSERT RLS policy missing';
  END IF;
END;
$$;

SELECT 'PFA refund runtime permission tests passed' AS result;
