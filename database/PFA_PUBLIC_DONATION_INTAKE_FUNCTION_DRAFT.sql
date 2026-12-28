-- PFA Little Bowl — public donation intake writer (review draft)
-- Adds immutable privacy/consent wording evidence and a narrow SECURITY DEFINER
-- function. Do not apply to the live PFA project until formally reviewed.
begin;

alter table public.sponsor_day_requests
  add column if not exists privacy_notice_version text,
  add column if not exists privacy_notice_accepted_at timestamptz;
alter table public.flexible_donation_requests
  add column if not exists privacy_notice_version text,
  add column if not exists privacy_notice_accepted_at timestamptz;
alter table public.communication_consents
  add column if not exists wording_version text;

create or replace function private.pfa_create_public_donation_request(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request_id uuid;
  v_request_type text;
  v_policy_version text;
  v_privacy_version text;
  v_amount bigint;
  v_consent jsonb;
begin
  if jsonb_typeof(p_payload) <> 'object'
     or coalesce(p_payload->>'privacyNoticeAccepted','false') <> 'true'
     or nullif(p_payload->>'policyVersion','') is null
     or nullif(p_payload->>'privacyNoticeVersion','') is null
     or nullif(p_payload->>'retentionScheduleId','') is null
     or nullif(p_payload->>'retentionEffectiveAt','') is null then
    raise exception 'Invalid public donation submission evidence';
  end if;

  v_request_type := p_payload->>'requestType';
  v_policy_version := p_payload->>'policyVersion';
  v_privacy_version := p_payload->>'privacyNoticeVersion';
  v_amount := (p_payload->>'amountPaise')::bigint;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Invalid donation amount';
  end if;

  if v_request_type = 'sponsor_day' then
    insert into public.sponsor_day_requests (
      sponsorship_date, donor_name, phone, email, dedication_category,
      dedication_message, amount_paise, currency,
      privacy_notice_version, privacy_notice_accepted_at
    ) values (
      (p_payload->>'sponsorshipDate')::date,
      p_payload->>'donorName', nullif(p_payload->>'phone',''),
      nullif(p_payload->>'email',''), p_payload->>'dedicationCategory',
      nullif(p_payload->>'dedicationMessage',''), v_amount, 'INR',
      v_privacy_version, now()
    ) returning id into v_request_id;
  elsif v_request_type = 'flexible_donation' then
    insert into public.flexible_donation_requests (
      donor_name, phone, email, amount_paise, currency, purpose,
      dedication_message, privacy_notice_version, privacy_notice_accepted_at
    ) values (
      p_payload->>'donorName', nullif(p_payload->>'phone',''),
      nullif(p_payload->>'email',''), v_amount, 'INR',
      nullif(p_payload->>'purpose',''), nullif(p_payload->>'dedicationMessage',''),
      v_privacy_version, now()
    ) returning id into v_request_id;
  else
    raise exception 'Unsupported donation request type';
  end if;

  for v_consent in select value from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb))
  loop
    insert into public.communication_consents (
      sponsor_day_request_id, flexible_donation_request_id,
      channel, purpose, consented, source, policy_version, wording_version
    ) values (
      case when v_request_type = 'sponsor_day' then v_request_id else null end,
      case when v_request_type = 'flexible_donation' then v_request_id else null end,
      v_consent->>'channel', v_consent->>'purpose',
      (v_consent->>'consented')::boolean,
      'public_donation_form', v_policy_version, v_consent->>'wordingVersion'
    );
  end loop;

  insert into public.admin_audit_log (
    action, entity_type, entity_id, after_snapshot
  ) values (
    'public_donation_request_created', v_request_type, v_request_id,
    jsonb_build_object(
      'amount_paise', v_amount,
      'currency', 'INR',
      'policy_version', v_policy_version,
      'privacy_notice_version', v_privacy_version,
      'retention_schedule_id', p_payload->>'retentionScheduleId',
      'retention_effective_at', p_payload->>'retentionEffectiveAt'
    )
  );

  return v_request_id;
end;
$$;

revoke all on function private.pfa_create_public_donation_request(jsonb) from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb) to pfa_payment_runtime;

commit;
