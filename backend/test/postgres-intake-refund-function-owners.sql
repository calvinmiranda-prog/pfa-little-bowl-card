\set ON_ERROR_STOP on
do $$
declare
  v record;
  v_name text;
  v_expected text;
begin
  foreach v_name in array array[
    'pfa_public_intake_function_owner',
    'pfa_refund_transaction_function_owner',
    'pfa_refund_capability_function_owner'
  ] loop
    select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
      into v from pg_roles where rolname=v_name;
    if not found or v.rolcanlogin or v.rolsuper or v.rolcreatedb
       or v.rolcreaterole or v.rolbypassrls then
      raise exception 'Unsafe or missing function owner role: %',v_name;
    end if;
  end loop;

  select pg_get_userbyid(proowner) into v_expected
    from pg_proc where oid='private.pfa_create_public_donation_request(jsonb)'::regprocedure;
  if v_expected <> 'pfa_public_intake_function_owner' then
    raise exception 'Public intake function owner mismatch: %',v_expected;
  end if;
  select pg_get_userbyid(proowner) into v_expected
    from pg_proc where oid='private.pfa_request_full_refund(uuid,text)'::regprocedure;
  if v_expected <> 'pfa_refund_transaction_function_owner' then
    raise exception 'Refund transaction owner mismatch: %',v_expected;
  end if;
  select pg_get_userbyid(proowner) into v_expected
    from pg_proc where oid='private.pfa_request_full_refund_by_capability(text,text)'::regprocedure;
  if v_expected <> 'pfa_refund_capability_function_owner' then
    raise exception 'Refund capability owner mismatch: %',v_expected;
  end if;

  if has_function_privilege('pfa_payment_runtime',
       'private.pfa_create_public_donation_request(jsonb)','EXECUTE')
     or has_function_privilege('pfa_payment_runtime',
       'private.pfa_request_full_refund_by_capability(text,text)','EXECUTE') then
    raise exception 'Legacy runtime retains public intake/refund execute grants';
  end if;
  if not has_function_privilege('pfa_payment_api',
       'private.pfa_create_public_donation_request(jsonb)','EXECUTE')
     or not has_function_privilege('pfa_payment_api',
       'private.pfa_request_full_refund_by_capability(text,text)','EXECUTE') then
    raise exception 'Function-only API role lacks intake/refund execute grants';
  end if;
  if has_table_privilege('pfa_payment_api','public.sponsor_day_requests','SELECT')
     or has_table_privilege('pfa_payment_api','public.payment_transactions','SELECT')
     or has_table_privilege('pfa_payment_api','public.payment_refund_requests','SELECT') then
    raise exception 'Function-only API role has direct sensitive table reads';
  end if;
  if has_function_privilege('pfa_payment_api',
       'private.pfa_request_full_refund(uuid,text)','EXECUTE') then
    raise exception 'Public API must not execute inner payment-ID refund function';
  end if;
  if not (select prosecdef from pg_proc
      where oid='private.pfa_create_public_donation_request(jsonb)'::regprocedure)
     or not (select prosecdef from pg_proc
      where oid='private.pfa_request_full_refund(uuid,text)'::regprocedure)
     or not (select prosecdef from pg_proc
      where oid='private.pfa_request_full_refund_by_capability(text,text)'::regprocedure) then
    raise exception 'Expected all three entry points to remain SECURITY DEFINER';
  end if;
end
$$;
select 'intake/refund owner and API privilege assertions passed' as result;
