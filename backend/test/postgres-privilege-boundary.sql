-- CI-only assertions for the PFA payment runtime privilege boundary.
-- Runs only against the disposable PostgreSQL service in GitHub Actions.
-- These assertions do NOT approve a production grant set.

DO $$
DECLARE
  v_role record;
  v_table text;
  v_column text;
BEGIN
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = 'pfa_payment_runtime') THEN
    RAISE EXCEPTION 'Runtime role must be neither superuser nor BYPASSRLS';
  END IF;

  FOREACH v_table IN ARRAY ARRAY[
    'sponsor_day_requests',
    'flexible_donation_requests',
    'payment_transactions',
    'payment_order_attempts',
    'webhook_events'
  ] LOOP
    IF has_table_privilege('anon', 'public.' || v_table, 'SELECT')
       OR has_table_privilege('authenticated', 'public.' || v_table, 'SELECT') THEN
      RAISE EXCEPTION 'Untrusted API role unexpectedly has table SELECT on %', v_table;
    END IF;
  END LOOP;

  FOREACH v_table IN ARRAY ARRAY['sponsor_day_requests','flexible_donation_requests'] LOOP
    FOREACH v_column IN ARRAY ARRAY['donor_name','phone','email','dedication_message'] LOOP
      IF has_column_privilege('pfa_payment_runtime', 'public.' || v_table, v_column, 'SELECT') THEN
        RAISE EXCEPTION 'Runtime role can read donor PII column %.%', v_table, v_column;
      END IF;
    END LOOP;

    IF NOT has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'id', 'SELECT')
       OR NOT has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'amount_paise', 'SELECT')
       OR NOT has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'currency', 'SELECT')
       OR NOT has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'payment_status', 'UPDATE') THEN
      RAISE EXCEPTION 'Runtime role is missing a narrow request/payment-summary privilege on %', v_table;
    END IF;

    IF has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'amount_paise', 'UPDATE')
       OR has_column_privilege('pfa_payment_runtime', 'public.' || v_table, 'currency', 'UPDATE') THEN
      RAISE EXCEPTION 'Runtime role can alter immutable financial terms on %', v_table;
    END IF;
  END LOOP;

  IF has_table_privilege('pfa_payment_runtime', 'public.sponsor_day_requests', 'DELETE')
     OR has_table_privilege('pfa_payment_runtime', 'public.flexible_donation_requests', 'DELETE')
     OR has_table_privilege('pfa_payment_runtime', 'public.payment_transactions', 'DELETE') THEN
    RAISE EXCEPTION 'Runtime role unexpectedly has DELETE on financial records';
  END IF;
END
$$;

SELECT 'PFA runtime privilege boundary assertions passed' AS result;
