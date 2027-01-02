-- Exact webhook API function allowlist and cross-identity denial checks.
-- Run after PFA_WEBHOOK_API_FUNCTION_ONLY_ROLE_DRAFT.sql.
DO $test$
DECLARE
  v_allowed oid[];
  v_function record;
  v_qualified text;
BEGIN
  v_allowed := ARRAY[
    to_regprocedure('private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)')::oid,
    to_regprocedure('private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)')::oid
  ];
  IF array_position(v_allowed,NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Webhook functions are missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='pfa_webhook_api'
    AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
    AND NOT rolreplication AND NOT rolbypassrls AND NOT rolinherit) THEN
    RAISE EXCEPTION 'Webhook group role is missing or unsafe';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members
    WHERE member='pfa_webhook_api'::regrole OR roleid='pfa_webhook_api'::regrole) THEN
    RAISE EXCEPTION 'Webhook group role must have no memberships';
  END IF;
  IF NOT has_schema_privilege('pfa_webhook_api','private','USAGE')
     OR has_schema_privilege('pfa_webhook_api','private','CREATE')
     OR has_schema_privilege('pfa_webhook_api','public','CREATE') THEN
    RAISE EXCEPTION 'Webhook schema privileges are not restricted';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND (has_table_privilege('pfa_webhook_api',c.oid,'SELECT')
        OR has_table_privilege('pfa_webhook_api',c.oid,'INSERT')
        OR has_table_privilege('pfa_webhook_api',c.oid,'UPDATE')
        OR has_table_privilege('pfa_webhook_api',c.oid,'DELETE')
        OR has_table_privilege('pfa_webhook_api',c.oid,'TRUNCATE'))
  ) THEN RAISE EXCEPTION 'Webhook API has direct public table access'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='S'
      AND (has_sequence_privilege('pfa_webhook_api',c.oid,'USAGE')
        OR has_sequence_privilege('pfa_webhook_api',c.oid,'SELECT')
        OR has_sequence_privilege('pfa_webhook_api',c.oid,'UPDATE'))
  ) THEN RAISE EXCEPTION 'Webhook API has direct public sequence access'; END IF;
  FOR v_function IN
    SELECT p.oid,n.nspname,p.proname,pg_catalog.pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private'
  LOOP
    v_qualified := v_function.nspname||'.'||v_function.proname||'('||v_function.args||')';
    IF has_function_privilege('pfa_webhook_api',v_function.oid,'EXECUTE')
       AND NOT (v_function.oid=ANY(v_allowed)) THEN
      RAISE EXCEPTION 'Webhook API can execute non-allowlisted function %',v_qualified;
    END IF;
  END LOOP;
  FOREACH v_qualified IN ARRAY ARRAY[
    'private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)',
    'private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)'
  ] LOOP
    IF NOT has_function_privilege('pfa_webhook_api',to_regprocedure(v_qualified),'EXECUTE') THEN
      RAISE EXCEPTION 'Webhook API cannot execute %',v_qualified;
    END IF;
  END LOOP;
  IF has_function_privilege('pfa_webhook_api','private.pfa_create_public_donation_request(jsonb)','EXECUTE')
     OR has_function_privilege('pfa_webhook_api','private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)','EXECUTE') THEN
    RAISE EXCEPTION 'Webhook API can execute public donation/order functions';
  END IF;
  IF has_function_privilege('pfa_payment_api',
       'private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)','EXECUTE')
     OR has_function_privilege('pfa_payment_api',
       'private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Public API can execute webhook functions';
  END IF;
  RAISE NOTICE 'PFA isolated webhook API privilege tests passed';
END
$test$;
