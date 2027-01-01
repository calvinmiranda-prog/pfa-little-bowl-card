-- PFA payment staging: read-only role and privilege evidence queries.
-- Run only after PFA has approved a dedicated staging project and supplied
-- an authorised read-only SQL session. This file performs no mutations.
-- Never include passwords, connection strings or secret values in exported evidence.

-- 1. Candidate LOGIN/group roles and dangerous attributes.
SELECT rolname, rolcanlogin, rolinherit, rolsuper, rolcreatedb,
       rolcreaterole, rolreplication, rolbypassrls
  FROM pg_roles
 WHERE rolname IN (
   'pfa_payment_api_login', 'pfa_payment_runtime',
   'pfa_checkout_verification_function_owner',
   'pfa_refund_reconcile_worker_api', 'pfa_refund_worker_api',
   'pfa_acknowledgement_delivery_worker_api',
   'postgres', 'service_role', 'authenticator', 'supabase_admin',
   'pg_read_all_data', 'pg_write_all_data'
 )
 ORDER BY rolname;

-- 2. Recursive membership closure, including paths through intermediate roles.
-- PostgreSQL 16+ exposes inherit_option and set_option on pg_auth_members.
WITH RECURSIVE role_walk AS (
  SELECT m.member AS origin_oid, m.roleid AS granted_oid,
         ARRAY[m.member, m.roleid]::oid[] AS path,
         1 AS depth
    FROM pg_auth_members m
   WHERE m.member IN (
     SELECT oid FROM pg_roles
      WHERE rolname IN (
        'pfa_payment_api_login', 'pfa_payment_runtime',
        'pfa_checkout_verification_function_owner',
        'pfa_refund_reconcile_worker_api', 'pfa_refund_worker_api',
        'pfa_acknowledgement_delivery_worker_api'
      )
   )
  UNION ALL
  SELECT w.origin_oid, m.roleid, w.path || m.roleid, w.depth + 1
    FROM role_walk w
    JOIN pg_auth_members m ON m.member = w.granted_oid
   WHERE NOT m.roleid = ANY(w.path)
     AND w.depth < 32
)
SELECT origin.rolname AS starting_role,
       granted.rolname AS inherited_or_settable_role,
       w.depth,
       array_to_string(ARRAY(
         SELECT p.rolname FROM unnest(w.path) WITH ORDINALITY x(role_oid, ord)
         JOIN pg_roles p ON p.oid = x.role_oid ORDER BY x.ord
       ), ' -> ') AS membership_path
  FROM role_walk w
  JOIN pg_roles origin ON origin.oid = w.origin_oid
  JOIN pg_roles granted ON granted.oid = w.granted_oid
 ORDER BY starting_role, depth, inherited_or_settable_role;

-- 3. Membership options (PostgreSQL 16+).
SELECT member_role.rolname AS member_role,
       granted_role.rolname AS granted_role,
       m.admin_option, m.inherit_option, m.set_option
  FROM pg_auth_members m
  JOIN pg_roles member_role ON member_role.oid = m.member
  JOIN pg_roles granted_role ON granted_role.oid = m.roleid
 WHERE member_role.rolname LIKE 'pfa\_%' ESCAPE '\'
    OR granted_role.rolname IN (
      'postgres', 'service_role', 'authenticator', 'supabase_admin',
      'pg_read_all_data', 'pg_write_all_data'
    )
 ORDER BY 1, 2;

-- 4. Schema privileges for the payment and worker roles.
SELECT r.rolname,
       has_schema_privilege(r.rolname, n.nspname, 'USAGE') AS can_use,
       has_schema_privilege(r.rolname, n.nspname, 'CREATE') AS can_create
  FROM pg_roles r
 CROSS JOIN pg_namespace n
 WHERE r.rolname LIKE 'pfa\_%' ESCAPE '\'
   AND n.nspname IN ('public', 'private')
 ORDER BY 1, 2;

-- 5. Effective privileges on payment tables. This is intentionally a
-- privilege matrix, not a row-level/donor-isolation claim.
SELECT r.rolname, c.oid::regclass AS relation,
       has_table_privilege(r.rolname, c.oid, 'SELECT') AS can_select_table,
       has_table_privilege(r.rolname, c.oid, 'INSERT') AS can_insert_table,
       has_table_privilege(r.rolname, c.oid, 'UPDATE') AS can_update_table,
       has_table_privilege(r.rolname, c.oid, 'DELETE') AS can_delete,
       has_table_privilege(r.rolname, c.oid, 'TRUNCATE') AS can_truncate
  FROM pg_roles r
 CROSS JOIN pg_class c
 JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE r.rolname LIKE 'pfa\_%' ESCAPE '\'
   AND n.nspname = 'public' AND c.relkind IN ('r','p')
   AND c.relname IN (
     'sponsor_day_requests', 'flexible_donation_requests',
     'payment_transactions', 'payment_order_attempts', 'webhook_events'
   )
 ORDER BY 1, 2;

-- 6. Column-level privileges on the same tables.
SELECT grantee.rolname, table_schema, table_name, column_name,
       privilege_type, is_grantable
  FROM information_schema.column_privileges cp
  JOIN pg_roles grantee ON grantee.rolname = cp.grantee
 WHERE table_schema = 'public'
   AND table_name IN (
     'sponsor_day_requests', 'flexible_donation_requests',
     'payment_transactions', 'payment_order_attempts', 'webhook_events'
   )
   AND grantee.rolname LIKE 'pfa\_%' ESCAPE '\'
 ORDER BY 1, 2, 3, 4, 5;

-- 7. Function owners, SECURITY DEFINER status, search_path and EXECUTE ACL.
SELECT n.nspname AS schema_name, p.proname, owner.rolname AS function_owner,
       p.prosecdef AS security_definer,
       p.proconfig,
       EXISTS (
         SELECT 1
           FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
          WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
       ) AS public_can_execute,
       pg_get_function_identity_arguments(p.oid) AS identity_arguments
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_roles owner ON owner.oid = p.proowner
 WHERE n.nspname IN ('public', 'private')
   AND (p.proname LIKE 'pfa\_%' ESCAPE '\'
        OR p.proname LIKE '%razorpay%')
 ORDER BY 1, 2;

-- 8. Default ACLs for objects created by payment/worker owners.
SELECT owner.rolname AS object_creator,
       COALESCE(n.nspname, '<all schemas>') AS schema_name,
       d.defaclobjtype,
       acl.grantee,
       acl.privilege_type,
       acl.is_grantable
  FROM pg_default_acl d
  JOIN pg_roles owner ON owner.oid = d.defaclrole
  LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) acl
 WHERE owner.rolname LIKE 'pfa\_%' ESCAPE '\'
 ORDER BY 1, 2, 3, 4, 5;

-- 9. RLS enabled/forced status and policy definitions on payment tables.
SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
       pol.polname, pol.polcmd, pol.polroles,
       pg_get_expr(pol.polqual, pol.polrelid) AS using_expression,
       pg_get_expr(pol.polwithcheck, pol.polrelid) AS with_check_expression
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_policy pol ON pol.polrelid = c.oid
 WHERE n.nspname = 'public'
   AND c.relname IN (
     'sponsor_day_requests', 'flexible_donation_requests',
     'payment_transactions', 'payment_order_attempts', 'webhook_events'
   )
 ORDER BY c.relname, pol.polname;

-- 10. Data API exposed schemas (configuration evidence, not a DB ACL).
-- Supabase's exposed-schema configuration is a Dashboard/API setting and
-- cannot be reliably inferred from pg_catalog alone. Record it separately
-- from the project's API settings; do not treat schema USAGE as proof of
-- Data API exposure or non-exposure.
