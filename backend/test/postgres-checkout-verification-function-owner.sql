-- Assertions for the isolated checkout-verification function owner.
do $$
declare
  v_owner text;
  v_definer boolean;
  v_config text[];
begin
  select r.rolname, p.prosecdef, p.proconfig
    into v_owner, v_definer, v_config
    from pg_proc p
    join pg_roles r on r.oid = p.proowner
   where p.oid = 'private.pfa_get_razorpay_checkout_verification(uuid)'::regprocedure;

  if v_owner is distinct from 'pfa_checkout_verification_function_owner' then
    raise exception 'checkout verification has unexpected owner: %', v_owner;
  end if;
  if v_definer is distinct from true then
    raise exception 'checkout verification must remain SECURITY DEFINER';
  end if;
  if not ('search_path='''' ' = any(coalesce(v_config, array[]::text[]))) then
    if not exists (
      select 1 from unnest(coalesce(v_config, array[]::text[])) x
       where x in ('search_path=""', 'search_path=')
    ) then
      raise exception 'checkout verification search_path is not pinned empty: %', v_config;
    end if;
  end if;
  if (select rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls
        from pg_roles where rolname='pfa_checkout_verification_function_owner') then
    raise exception 'checkout verification owner has unsafe role attributes';
  end if;
  if has_table_privilege('pfa_checkout_verification_function_owner',
                         'public.payment_transactions', 'SELECT') then
    raise exception 'checkout owner unexpectedly has table-wide SELECT';
  end if;
  if not has_column_privilege('pfa_checkout_verification_function_owner',
                              'public.payment_transactions', 'gateway_order_id', 'SELECT')
     or not has_column_privilege('pfa_checkout_verification_function_owner',
                                 'public.payment_transactions', 'amount_paise', 'SELECT')
     or not has_column_privilege('pfa_checkout_verification_function_owner',
                                 'public.payment_transactions', 'currency', 'SELECT')
     or not has_column_privilege('pfa_checkout_verification_function_owner',
                                 'public.payment_transactions', 'status', 'SELECT')
     or not has_column_privilege('pfa_checkout_verification_function_owner',
                                 'public.payment_transactions', 'gateway', 'SELECT')
     or not has_column_privilege('pfa_checkout_verification_function_owner',
                                 'public.payment_transactions', 'id', 'SELECT') then
    raise exception 'checkout owner is missing required column SELECT';
  end if;
  if has_column_privilege('pfa_checkout_verification_function_owner',
                          'public.payment_transactions', 'gateway_payment_id', 'SELECT')
     or has_table_privilege('pfa_checkout_verification_function_owner',
                            'public.payment_transactions', 'UPDATE') then
    raise exception 'checkout owner has excess payment access';
  end if;
end;
$$;
