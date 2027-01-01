-- Negative privilege tests for the function-only public payment API role.
-- Run after PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql and all function drafts.
DO $test$
DECLARE
  v_role oid;
  v_function record;
  -- Compare function OIDs, not pg_get_function_identity_arguments text:
  -- PostgreSQL may include argument names in that display string.
  v_allowed oid[];
  v_qualified text;
BEGIN
  v_allowed := ARRAY[
    to_regprocedure('private.pfa_create_public_donation_request(jsonb)')::oid,
    to_regprocedure('private.pfa_request_full_refund_by_capability(text,text)')::oid,
    to_regprocedure('private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)')::oid,
    to_regprocedure('private.pfa_attach_razorpay_order(uuid,text)')::oid,
    to_regprocedure('private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)')::oid,
    to_regprocedure('private.pfa_get_razorpay_checkout_verification(uuid)')::oid,
  ];
  IF array_position(v_allowed, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'One or more expected payment API functions are missing';
  END IF;

  SELECT oid INTO v_role FROM pg_catalog.pg_roles WHERE rolname='pfa_payment_api';
  IF v_role IS NULL THEN RAISE EXCEPTION 'pfa_payment_api role is missing'; END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
     WHERE oid=v_role AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole
       OR rolreplication OR rolbypassrls OR rolinherit)
  ) THEN RAISE EXCEPTION 'pfa_payment_api has unsafe role attributes'; END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=v_role OR roleid=v_role) THEN
    RAISE EXCEPTION 'pfa_payment_api has role memberships; group role must be isolated'; END IF;

  IF NOT has_schema_privilege('pfa_payment_api','private','USAGE') THEN
    RAISE EXCEPTION 'pfa_payment_api lacks private schema USAGE'; END IF;
  IF has_schema_privilege('pfa_payment_api','private','CREATE')
     OR has_schema_privilege('pfa_payment_api','public','CREATE') THEN
    RAISE EXCEPTION 'pfa_payment_api unexpectedly has schema CREATE'; END IF;

  -- CREATE is forbidden. TEMP is commonly granted to PUBLIC by PostgreSQL
  -- database defaults; this role-specific draft does not revoke a database-wide
  -- PUBLIC privilege. Temporary objects do not grant access to PFA base tables.
  IF has_database_privilege('pfa_payment_api',current_database(),'CREATE') THEN
    RAISE EXCEPTION 'pfa_payment_api unexpectedly has database CREATE'; END IF;

  -- No direct access to any PFA public base table.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND (has_table_privilege('pfa_payment_api',c.oid,'SELECT')
        OR has_table_privilege('pfa_payment_api',c.oid,'INSERT')
        OR has_table_privilege('pfa_payment_api',c.oid,'UPDATE')
        OR has_table_privilege('pfa_payment_api',c.oid,'DELETE')
        OR has_table_privilege('pfa_payment_api',c.oid,'TRUNCATE'))
  ) THEN RAISE EXCEPTION 'pfa_payment_api has direct public table privileges'; END IF;

  -- Sequence ACL checks must only be evaluated for actual sequences.
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='S'
      AND (has_sequence_privilege('pfa_payment_api',c.oid,'USAGE')
        OR has_sequence_privilege('pfa_payment_api',c.oid,'SELECT')
        OR has_sequence_privilege('pfa_payment_api',c.oid,'UPDATE'))
  ) THEN RAISE EXCEPTION 'pfa_payment_api has direct public sequence privileges'; END IF;

  -- Exact EXECUTE allowlist: no other private function may be callable.
  FOR v_function IN
    SELECT p.oid, n.nspname, p.proname,
           pg_catalog.pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='private'
  LOOP
    v_qualified := v_function.nspname||'.'||v_function.proname||'('||v_function.args||')';
    IF has_function_privilege('pfa_payment_api',v_function.oid,'EXECUTE')
       AND NOT (v_function.oid = ANY(v_allowed)) THEN
      RAISE EXCEPTION 'pfa_payment_api can execute non-allowlisted function %',v_qualified;
    END IF;
  END LOOP;

  FOREACH v_qualified IN ARRAY v_allowed LOOP
    IF to_regprocedure(v_qualified) IS NULL THEN
      RAISE EXCEPTION 'Expected API function is missing: %',v_qualified;
    END IF;
    IF NOT has_function_privilege('pfa_payment_api',to_regprocedure(v_qualified),'EXECUTE') THEN
      RAISE EXCEPTION 'pfa_payment_api cannot execute required function %',v_qualified;
    END IF;
  END LOOP;

  -- Webhook and worker functions must remain inaccessible to this API role.
  IF has_function_privilege('pfa_payment_api',
       to_regprocedure('private.pfa_process_razorpay_captured_payment(text,text,text,bigint,text)'),'EXECUTE')
     OR has_function_privilege('pfa_payment_api',
       to_regprocedure('private.pfa_process_razorpay_refund_event(text,text,text,text,bigint,text,text,text)'),'EXECUTE')
     OR has_function_privilege('pfa_payment_api',
       to_regprocedure('private.pfa_claim_refund_submission()'),'EXECUTE')
     OR has_function_privilege('pfa_payment_api',
       to_regprocedure('private.pfa_claim_refunds_for_reconciliation(integer)'),'EXECUTE')
     OR has_function_privilege('pfa_payment_api',
       to_regprocedure('private.pfa_claim_acknowledgement_batch(integer,integer)'),'EXECUTE')
  THEN RAISE EXCEPTION 'pfa_payment_api can execute a worker-only function'; END IF;

  RAISE NOTICE 'PFA function-only payment API privilege tests passed';
END
$test$;
