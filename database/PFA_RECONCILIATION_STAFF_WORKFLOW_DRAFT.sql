-- PFA Little Bowl — restricted staff reconciliation workflow
-- REVIEW DRAFT only. Apply after v4 schema and incident register.
begin;

grant select on table public.payment_reconciliation_incidents to authenticated;
drop policy if exists pfa_staff_incident_select on public.payment_reconciliation_incidents;
create policy pfa_staff_incident_select
  on public.payment_reconciliation_incidents
  for select to authenticated
  using (private.pfa_has_any_role(array['owner','admin','finance']));

-- No direct authenticated INSERT/UPDATE/DELETE. Runtime INSERT remains intact.
revoke insert, update, delete, truncate on table public.payment_reconciliation_incidents
  from public, anon, authenticated;

create or replace function private.pfa_resolve_reconciliation_incident(
  p_incident_id uuid, p_resolution_note text
)
returns table (incident_id uuid, incident_status text, resolved_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_before jsonb;
  v_after jsonb;
  v_at timestamptz := now();
begin
  if v_actor is null then raise exception 'Authentication required'; end if;
  v_role := private.pfa_current_role();
  if v_role not in ('owner','admin','finance') then
    raise exception 'Not authorised to resolve payment reconciliation incidents';
  end if;
  if p_resolution_note is null or length(btrim(p_resolution_note)) < 8
     or length(p_resolution_note) > 2000 then
    raise exception 'A resolution note of 8 to 2000 characters is required';
  end if;

  select to_jsonb(i) into v_before
    from public.payment_reconciliation_incidents i
   where i.id = p_incident_id for update;
  if v_before is null then raise exception 'Incident not found'; end if;
  if v_before->>'status' <> 'open' then raise exception 'Incident has already been resolved'; end if;

  update public.payment_reconciliation_incidents i
     set status = 'resolved', resolution_note = btrim(p_resolution_note),
         resolved_by = v_actor, resolved_at = v_at
   where i.id = p_incident_id and i.status = 'open'
   returning to_jsonb(i) into v_after;
  if v_after is null then raise exception 'Incident was concurrently resolved; reload before continuing'; end if;

  insert into public.admin_audit_log
    (actor_user_id, action, entity_type, entity_id, before_snapshot, after_snapshot)
  values
    (v_actor, 'payment_reconciliation_incident.resolved',
     'payment_reconciliation_incident', p_incident_id, v_before, v_after);

  return query select p_incident_id, 'resolved'::text, v_at;
end;
$$;

revoke all on function private.pfa_resolve_reconciliation_incident(uuid, text) from public, anon;
grant execute on function private.pfa_resolve_reconciliation_incident(uuid, text) to authenticated;
commit;

-- No alert delivery is included. A notification outbox/worker remains a
-- separate release gate; do not treat this RPC as a complete alerting system.
