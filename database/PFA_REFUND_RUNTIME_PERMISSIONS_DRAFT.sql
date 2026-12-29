-- PFA Little Bowl — restricted payment runtime permissions for refund webhooks
-- STATUS: REVIEW DRAFT. Apply only after the refund ledger and request function.
-- Grants only the fields used by the signed webhook processor. No donor PII.
begin;

grant select (
  id, payment_transaction_id, amount_paise, currency, refund_method, status,
  provider_refund_id, provider_status, requested_at
)
on public.payment_refund_requests to pfa_payment_runtime;

grant update (
  status, provider_refund_id, provider_status, provider_failure_code,
  completed_at, completion_evidence_ref, updated_at
)
on public.payment_refund_requests to pfa_payment_runtime;

grant insert on public.payment_refund_events to pfa_payment_runtime;

drop policy if exists pfa_payment_runtime_refund_select
  on public.payment_refund_requests;
create policy pfa_payment_runtime_refund_select
  on public.payment_refund_requests
  for select to pfa_payment_runtime using (true);

drop policy if exists pfa_payment_runtime_refund_update
  on public.payment_refund_requests;
create policy pfa_payment_runtime_refund_update
  on public.payment_refund_requests
  for update to pfa_payment_runtime using (true) with check (true);

drop policy if exists pfa_payment_runtime_refund_event_insert
  on public.payment_refund_events;
create policy pfa_payment_runtime_refund_event_insert
  on public.payment_refund_events
  for insert to pfa_payment_runtime with check (true);

commit;
