-- Assertions for the isolated acknowledgement SECURITY DEFINER owner.
\set ON_ERROR_STOP on

do $$
declare
  v_role oid;
  v_fn_owner oid;
begin
  select oid into v_role from pg_roles
   where rolname = 'pfa_acknowledgement_function_owner';
  if v_role is null then raise exception 'acknowledgement owner role missing'; end if;
  if (select rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls
        from pg_roles where oid = v_role) then
    raise exception 'acknowledgement owner has unsafe role attributes';
  end if;

  select proowner into v_fn_owner from pg_proc
   where oid = 'private.pfa_issue_acknowledgement_after_verified_payment()'::regprocedure;
  if v_fn_owner <> v_role then
    raise exception 'acknowledgement SECURITY DEFINER function has unexpected owner';
  end if;

  if (select proowner from pg_proc
       where oid = 'private.pfa_require_verified_payment_for_ack()'::regprocedure) <> v_role then
    raise exception 'verified-payment guard trigger has unexpected owner';
  end if;

  if not has_sequence_privilege(v_role, 'private.pfa_acknowledgement_number_seq', 'USAGE')
     or not has_sequence_privilege(v_role, 'private.pfa_acknowledgement_number_seq', 'SELECT') then
    raise exception 'acknowledgement owner lacks required sequence access';
  end if;
  if has_table_privilege(v_role, 'public.sponsor_day_requests', 'UPDATE')
     or has_table_privilege(v_role, 'public.flexible_donation_requests', 'UPDATE')
     or has_table_privilege(v_role, 'public.communication_consents', 'INSERT')
     or has_table_privilege(v_role, 'public.admin_audit_log', 'UPDATE')
     or has_table_privilege(v_role, 'public.acknowledgement_delivery_outbox', 'DELETE') then
    raise exception 'acknowledgement owner has excess table privileges';
  end if;
  if not has_column_privilege(v_role, 'public.sponsor_day_requests', 'email', 'SELECT')
     or not has_column_privilege(v_role, 'public.sponsor_day_requests', 'phone', 'SELECT')
     or has_column_privilege(v_role, 'public.sponsor_day_requests', 'donor_name', 'SELECT')
     or has_column_privilege(v_role, 'public.flexible_donation_requests', 'donor_name', 'SELECT') then
    raise exception 'acknowledgement owner column boundary is incorrect';
  end if;
  if has_table_privilege('pfa_webhook_function_owner', 'public.sponsor_day_requests', 'SELECT')
     or has_table_privilege('pfa_payment_runtime', 'public.sponsor_day_requests', 'SELECT') then
    raise exception 'donor contact access leaked to payment/webhook runtime';
  end if;
end $$;
