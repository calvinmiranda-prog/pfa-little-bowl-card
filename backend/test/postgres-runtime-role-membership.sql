-- Assert the payment runtime candidate is a restricted group role and
-- cannot inherit privileges from another role. Production LOGIN provisioning
-- remains a separate, out-of-band staging task.
DO $$
DECLARE
  v_role oid;
  v_name text;
BEGIN
  SELECT oid INTO v_role FROM pg_roles WHERE rolname = 'pfa_payment_runtime';
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'pfa_payment_runtime role is missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
     WHERE oid = v_role
       AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole
            OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'payment runtime role has an unsafe role attribute';
  END IF;

  -- This role is a permission group, not a login and not a member of
  -- another role. The separately provisioned LOGIN must be checked in staging.
  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = v_role) THEN
    RAISE EXCEPTION 'payment runtime role inherits membership from another role';
  END IF;

  -- Defensive transitive checks against known Supabase privileged roles.
  FOREACH v_name IN ARRAY ARRAY[
    'postgres', 'service_role', 'authenticator', 'supabase_admin',
    'pg_read_all_data', 'pg_write_all_data'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_name)
       AND pg_has_role(v_role, v_name, 'MEMBER') THEN
      RAISE EXCEPTION 'payment runtime role can inherit privileged role %', v_name;
    END IF;
  END LOOP;

  IF has_schema_privilege('pfa_payment_runtime', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'payment runtime role unexpectedly has CREATE on public';
  END IF;
END
$$;

SELECT 'PFA payment runtime role membership assertions passed' AS result;
