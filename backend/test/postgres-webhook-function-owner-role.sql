\set ON_ERROR_STOP on

-- Disposable PostgreSQL 17 assertions for the isolated webhook function owner.
-- This checks the permission boundary only; it does not prove webhook functions
-- or their trigger chains work. Those require the separate integration suite.

do $$
declare
  v_role record;
begin
  select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
    into v_role
    from pg_catalog.pg_roles
   where rolname = 'pfa_webhook_function_owner';

  if not found then raise exception 'webhook function-owner role is missing'; end if;
  if v_role.rolcanlogin or v_role.rolsuper or v_role.rolcreatedb
     or v_role.rolcreaterole or v_role.rolbypassrls then
    raise exception 'webhook function-owner role has unsafe role attributes';
  end if;

  if pg_catalog.pg_has_role('pfa_webhook_function_owner',
                            'pfa_payment_runtime', 'MEMBER')
     or pg_catalog.pg_has_role('pfa_payment_runtime',
                               'pfa_webhook_function_owner', 'MEMBER') then
    raise exception 'webhook function-owner role and payment runtime must be separate';
  end if;

  if pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.sponsor_day_requests', 'donor_name', 'SELECT')
     or pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.sponsor_day_requests', 'phone', 'SELECT')
     or pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.sponsor_day_requests', 'email', 'SELECT')
     or pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.flexible_donation_requests', 'donor_name', 'SELECT')
     or pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.flexible_donation_requests', 'phone', 'SELECT')
     or pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.flexible_donation_requests', 'email', 'SELECT') then
    raise exception 'webhook function owner must not read donor contact fields';
  end if;

  if pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.acknowledgements', 'SELECT')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.acknowledgement_delivery_outbox', 'SELECT')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.communication_consents', 'SELECT')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.admin_audit_log', 'SELECT') then
    raise exception 'webhook function owner has direct acknowledgement/PII access';
  end if;

  if pg_catalog.has_sequence_privilege(
       'pfa_webhook_function_owner',
       'private.pfa_acknowledgement_number_seq', 'USAGE')
     or pg_catalog.has_sequence_privilege(
       'pfa_webhook_function_owner',
       'private.pfa_acknowledgement_number_seq', 'SELECT') then
    raise exception 'webhook function owner must not use acknowledgement sequence';
  end if;

  if not pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.payment_transactions', 'status', 'UPDATE')
     or not pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.payment_transactions', 'gateway_payment_id', 'UPDATE')
     or not pg_catalog.has_column_privilege(
       'pfa_webhook_function_owner',
       'public.webhook_events', 'processing_status', 'UPDATE')
     or not pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.payment_refund_events', 'INSERT')
     or not pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.payment_reconciliation_incidents', 'INSERT') then
    raise exception 'webhook function owner is missing a required narrow grant';
  end if;

  if pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.payment_transactions', 'DELETE')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.payment_order_attempts', 'DELETE')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.payment_refund_requests', 'DELETE')
     or pg_catalog.has_table_privilege(
       'pfa_webhook_function_owner',
       'public.webhook_events', 'TRUNCATE') then
    raise exception 'webhook function owner has destructive table privileges';
  end if;

  if not pg_catalog.has_schema_privilege(
       'pfa_webhook_function_owner', 'private', 'USAGE') then
    raise exception 'webhook function owner lacks private schema usage';
  end if;
end;
$$;

-- Ensure explicit RLS policies exist for the new role on each directly
-- accessed table. Table grants alone must not silently bypass RLS.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'sponsor_day_requests',
    'flexible_donation_requests',
    'payment_transactions',
    'webhook_events',
    'payment_order_attempts',
    'payment_refund_requests',
    'payment_refund_events',
    'payment_reconciliation_incidents'
  ] loop
    if not exists (
      select 1
        from pg_catalog.pg_policies p
       where p.schemaname = 'public'
         and p.tablename = v_table
         and 'pfa_webhook_function_owner' = any(p.roles::text[])
    ) then
      raise exception 'missing explicit webhook-owner RLS policy on public.%', v_table;
    end if;
  end loop;
end;
$$;

select 'webhook function-owner privilege boundary assertions passed' as result;
