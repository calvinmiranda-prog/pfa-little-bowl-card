-- Disposable PostgreSQL 17 assertions for the order-function owner candidate.
do $$
declare
  fn text;
  owner_name text;
  bad_count integer;
begin
  foreach fn in array array[
    'private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)',
    'private.pfa_attach_razorpay_order(uuid,text)',
    'private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)'
  ] loop
    select pg_catalog.pg_get_userbyid(p.proowner) into owner_name
      from pg_catalog.pg_proc p where p.oid=fn::regprocedure;
    if owner_name <> 'pfa_order_function_owner' then
      raise exception 'Unexpected owner % for %',owner_name,fn;
    end if;
    if not (select p.prosecdef from pg_catalog.pg_proc p where p.oid=fn::regprocedure) then
      raise exception 'Order function % is not SECURITY DEFINER',fn;
    end if;
    if not has_function_privilege('pfa_payment_api',fn,'execute') then
      raise exception 'API role lacks EXECUTE on %',fn;
    end if;
    if has_function_privilege('pfa_payment_runtime',fn,'execute')
       or has_function_privilege('authenticated',fn,'execute')
       or has_function_privilege('anon',fn,'execute')
       or has_function_privilege('public',fn,'execute') then
      raise exception 'Untrusted/stale role retains EXECUTE on %',fn;
    end if;
  end loop;

  if has_schema_privilege('pfa_order_function_owner','private','create') then
    raise exception 'Order function owner retained CREATE on private schema';
  end if;

  select count(*) into bad_count from pg_catalog.pg_roles
   where rolname='pfa_order_function_owner'
     and (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls);
  if bad_count <> 0 then raise exception 'Unsafe order-function owner attributes'; end if;

  if has_table_privilege('pfa_payment_api','public.payment_transactions','select')
     or has_table_privilege('pfa_payment_api','public.payment_transactions','insert')
     or has_table_privilege('pfa_payment_api','public.payment_transactions','update')
     or has_table_privilege('pfa_payment_api','public.payment_order_attempts','select')
     or has_table_privilege('pfa_payment_api','public.payment_order_attempts','insert')
     or has_table_privilege('pfa_payment_api','public.payment_order_attempts','update')
     or has_table_privilege('pfa_payment_api','public.sponsor_day_requests','select')
     or has_table_privilege('pfa_payment_api','public.flexible_donation_requests','select') then
    raise exception 'API role has direct payment/request table privileges';
  end if;

  -- The candidate intentionally grants column-level privileges, not
  -- table-level privileges. Assert the exact columns used by the RPCs.
  if not has_column_privilege('pfa_order_function_owner','public.payment_transactions','id','select')
     or not has_column_privilege('pfa_order_function_owner','public.payment_transactions','gateway','insert')
     or not has_column_privilege('pfa_order_function_owner','public.payment_order_attempts','id','select')
     or not has_column_privilege('pfa_order_function_owner','public.payment_order_attempts','provider_receipt','insert') then
    raise exception 'Order function owner lacks required column privileges';
  end if;

  -- Explicitly deny sensitive data and destructive privileges.
  if has_table_privilege('pfa_order_function_owner','public.sponsor_day_requests','select')
     or has_table_privilege('pfa_order_function_owner','public.flexible_donation_requests','select') then
    raise exception 'Order owner unexpectedly has table-wide request SELECT';
  end if;
  if has_table_privilege('pfa_order_function_owner','public.payment_transactions','delete')
     or has_table_privilege('pfa_order_function_owner','public.payment_transactions','truncate')
     or has_table_privilege('pfa_order_function_owner','public.payment_order_attempts','delete')
     or has_table_privilege('pfa_order_function_owner','public.payment_order_attempts','truncate') then
    raise exception 'Order owner has destructive payment privileges';
  end if;

  -- PII columns must remain inaccessible.
  if has_column_privilege('pfa_order_function_owner','public.sponsor_day_requests','donor_name','select')
     or has_column_privilege('pfa_order_function_owner','public.sponsor_day_requests','phone','select')
     or has_column_privilege('pfa_order_function_owner','public.sponsor_day_requests','email','select')
     or has_column_privilege('pfa_order_function_owner','public.flexible_donation_requests','donor_name','select')
     or has_column_privilege('pfa_order_function_owner','public.flexible_donation_requests','phone','select')
     or has_column_privilege('pfa_order_function_owner','public.flexible_donation_requests','email','select') then
    raise exception 'Order owner has donor PII column access';
  end if;

  raise notice 'PFA Razorpay order-owner structural assertions passed';
end
$$;
