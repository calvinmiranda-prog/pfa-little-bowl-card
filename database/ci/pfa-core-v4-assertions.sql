-- Assertions for the isolated core v4 migration only.
-- Executed against a disposable PostgreSQL 17 service in GitHub Actions.
do $$
declare
  t text;
  owner_name text;
  bad_count integer;
begin
  foreach t in array array[
    'admin_profiles','sponsor_day_requests','flexible_donation_requests',
    'payment_transactions','acknowledgements','communication_consents',
    'reminders','webhook_events','admin_audit_log'
  ] loop
    if to_regclass('public.' || t) is null then
      raise exception 'Missing core table public.%', t;
    end if;
    if not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t)) then
      raise exception 'RLS is not enabled on public.%', t;
    end if;
  end loop;

  foreach t in array array[
    'sponsor_day_requests','flexible_donation_requests',
    'payment_transactions','acknowledgements','communication_consents',
    'reminders','webhook_events','admin_audit_log'
  ] loop
    if has_table_privilege('anon', 'public.' || t, 'select')
       or has_table_privilege('anon', 'public.' || t, 'insert')
       or has_table_privilege('anon', 'public.' || t, 'update')
       or has_table_privilege('anon', 'public.' || t, 'delete')
       or has_table_privilege('anon', 'public.' || t, 'truncate')
       or has_table_privilege('authenticated', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'insert')
       or has_table_privilege('authenticated', 'public.' || t, 'update')
       or has_table_privilege('authenticated', 'public.' || t, 'delete')
       or has_table_privilege('authenticated', 'public.' || t, 'truncate')
       or has_table_privilege('service_role', 'public.' || t, 'select')
       or has_table_privilege('service_role', 'public.' || t, 'insert')
       or has_table_privilege('service_role', 'public.' || t, 'update')
       or has_table_privilege('service_role', 'public.' || t, 'delete')
       or has_table_privilege('service_role', 'public.' || t, 'truncate') then
      raise exception 'Unexpected direct API table privilege on public.%', t;
    end if;
  end loop;

  if not has_table_privilege('authenticated', 'public.admin_profiles', 'select') then
    raise exception 'Authenticated admin profile read is missing';
  end if;
  if has_table_privilege('anon', 'public.admin_profiles', 'select')
     or has_table_privilege('service_role', 'public.admin_profiles', 'select') then
    raise exception 'Unexpected anon/service_role admin profile read privilege';
  end if;

  if has_function_privilege('anon', 'private.pfa_current_role()', 'execute')
     or has_function_privilege('service_role', 'private.pfa_current_role()', 'execute')
     or has_function_privilege('anon', 'private.pfa_has_any_role(text[])', 'execute')
     or has_function_privilege('service_role', 'private.pfa_has_any_role(text[])', 'execute') then
    raise exception 'Unexpected role-predicate execution privilege';
  end if;
  if not has_function_privilege('authenticated', 'private.pfa_current_role()', 'execute')
     or not has_function_privilege('authenticated', 'private.pfa_has_any_role(text[])', 'execute') then
    raise exception 'Authenticated role-predicate execution grant is missing';
  end if;

  select pg_get_userbyid(p.proowner)
    into owner_name
    from pg_proc p
   where p.oid = 'private.pfa_current_role()'::regprocedure;
  if owner_name <> 'pfa_role_predicate_owner' then
    raise exception 'pfa_current_role owner is %, expected pfa_role_predicate_owner', owner_name;
  end if;

  select pg_get_userbyid(p.proowner)
    into owner_name
    from pg_proc p
   where p.oid = 'private.pfa_has_any_role(text[])'::regprocedure;
  if owner_name <> 'pfa_role_predicate_owner' then
    raise exception 'pfa_has_any_role owner is %, expected pfa_role_predicate_owner', owner_name;
  end if;

  select count(*) into bad_count
    from pg_roles
   where rolname = 'pfa_role_predicate_owner'
     and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls);
  if bad_count <> 0 then
    raise exception 'Role predicate owner has unsafe role attributes';
  end if;

  raise notice 'PFA core v4 PostgreSQL 17 assertions passed';
end
$$;
