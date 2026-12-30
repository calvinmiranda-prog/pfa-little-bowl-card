\set ON_ERROR_STOP on

do $$
declare
  v_owner oid;
  v_api oid;
  v_fn oid;
begin
  select oid into v_owner from pg_roles where rolname='pfa_ack_delivery_function_owner';
  select oid into v_api from pg_roles where rolname='pfa_ack_delivery_worker_api';
  if v_owner is null or v_api is null then raise exception 'delivery worker roles missing'; end if;

  if (select rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls
        from pg_roles where oid=v_owner) then
    raise exception 'delivery function owner has unsafe attributes';
  end if;
  if (select rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls
        from pg_roles where oid=v_api) then
    raise exception 'delivery API role has unsafe attributes';
  end if;

  foreach v_fn in array array[
    'private.pfa_claim_acknowledgement_batch(integer,integer)'::regprocedure::oid,
    'private.pfa_get_acknowledgement_send_context(uuid,uuid)'::regprocedure::oid,
    'private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)'::regprocedure::oid
  ] loop
    if (select proowner from pg_proc where oid=v_fn) <> v_owner then
      raise exception 'delivery function has unexpected owner';
    end if;
    if not has_function_privilege(v_api,v_fn,'EXECUTE') then
      raise exception 'worker API missing function EXECUTE';
    end if;
    if has_function_privilege('pfa_payment_runtime',v_fn,'EXECUTE')
       or has_function_privilege('pfa_acknowledgement_function_owner',v_fn,'EXECUTE')
       or has_function_privilege('anon',v_fn,'EXECUTE')
       or has_function_privilege('authenticated',v_fn,'EXECUTE')
       or has_function_privilege('service_role',v_fn,'EXECUTE') then
      raise exception 'delivery function EXECUTE leaked to another role';
    end if;
  end loop;

  if has_table_privilege(v_api,'public.acknowledgement_delivery_outbox','SELECT')
     or has_table_privilege(v_api,'public.acknowledgement_delivery_outbox','UPDATE')
     or has_table_privilege(v_api,'public.acknowledgements','SELECT')
     or has_table_privilege(v_api,'public.payment_transactions','SELECT')
     or has_table_privilege(v_api,'public.sponsor_day_requests','SELECT')
     or has_table_privilege(v_api,'public.flexible_donation_requests','SELECT')
     or has_table_privilege(v_api,'public.communication_consents','SELECT') then
    raise exception 'worker API has direct table access';
  end if;

  if has_column_privilege(v_owner,'public.sponsor_day_requests','donor_name','SELECT')
     or has_column_privilege(v_owner,'public.flexible_donation_requests','donor_name','SELECT')
     or has_table_privilege(v_owner,'public.admin_audit_log','SELECT')
     or has_table_privilege(v_owner,'public.payment_transactions','UPDATE') then
    raise exception 'delivery function owner has excess data privileges';
  end if;

  if not (select relrowsecurity from pg_class where oid='public.acknowledgement_delivery_outbox'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.acknowledgements'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.payment_transactions'::regclass)
     or not (select relrowsecurity from pg_class where oid='public.communication_consents'::regclass) then
    raise exception 'RLS must remain enabled on delivery data tables';
  end if;
end $$;

-- Execute the public worker interface as the dedicated API role. It must
-- return a bounded empty batch in this fixture and cannot access tables.
set role pfa_ack_delivery_worker_api;
select count(*) as empty_claim_count
  from private.pfa_claim_acknowledgement_batch(5,8);
reset role;
