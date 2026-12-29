-- CI assertions for default privileges on the PFA project owner and CI owner.
-- Supabase currently grants new public objects broadly unless defaults are
-- explicitly revoked. The v4 migration hardens the real Supabase postgres role;
-- the workflow mirrors the same rule for pfa_test so later CI migrations model
-- the production creation context.

DO $$
DECLARE
  v_owner text;
BEGIN
  FOREACH v_owner IN ARRAY ARRAY['postgres','pfa_test'] LOOP
    IF EXISTS (
      SELECT 1
        FROM pg_default_acl d
        CROSS JOIN LATERAL aclexplode(d.defaclacl) a
       WHERE d.defaclrole = v_owner::regrole
         AND d.defaclnamespace = 'public'::regnamespace
         AND d.defaclobjtype IN ('r','S','f')
         AND a.grantee IN (
           'anon'::regrole,
           'authenticated'::regrole,
           'service_role'::regrole
         )
    ) THEN
      RAISE EXCEPTION 'Default privileges for % still grant public API roles in schema public', v_owner;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_default_acl d
        CROSS JOIN LATERAL aclexplode(d.defaclacl) a
       WHERE d.defaclrole = v_owner::regrole
         AND d.defaclobjtype = 'f'
         AND a.grantee = 0
         AND a.privilege_type = 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Default function EXECUTE remains granted to PUBLIC for %', v_owner;
    END IF;
  END LOOP;
END
$$;

SELECT 'PFA default privilege hardening assertions passed' AS result;
