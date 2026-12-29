-- PFA Little Bowl — public donation intake writer (review draft)
-- Adds immutable privacy/consent wording evidence and a narrow SECURITY DEFINER
-- function. Do not apply to the live PFA project until formally reviewed.
begin;

-- Trusted policy snapshots are installed only by an authorised PFA migration/
-- administration process. The payment runtime role receives no table access.
create table if not exists private.pfa_donation_policy_versions (
  policy_version text primary key,
  policy_document jsonb not null,
  effective_at timestamptz not null,
  expires_at timestamptz not null,
  active boolean not null default false,
  created_at timestamptz not null default now(),
  constraint pfa_donation_policy_document_object check (jsonb_typeof(policy_document) = 'object'),
  constraint pfa_donation_policy_window check (expires_at > effective_at)
);
revoke all on table private.pfa_donation_policy_versions from public, anon, authenticated, pfa_payment_runtime;

-- Stores a random client key, SHA-256 payload digest and resulting request UUID.
-- The advisory lock serializes concurrent retries for the same key.
create table if not exists private.pfa_public_donation_request_idempotency (
  idempotency_key uuid primary key,
  request_type text not null check (request_type in ('sponsor_day','flexible_donation')),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  request_id uuid not null,
  created_at timestamptz not null default now()
);
revoke all on table private.pfa_public_donation_request_idempotency
  from public, anon, authenticated, pfa_payment_runtime;

-- A donor refund bearer is stored only as a SHA-256 digest and is bound to
-- exactly one newly-created donation request. No application role can read it.
create table if not exists private.pfa_donor_refund_capabilities (
  id uuid primary key default gen_random_uuid(),
  request_type text not null check (request_type in ('sponsor_day','flexible_donation')),
  request_id uuid not null,
  capability_hash text not null unique check (length(capability_hash) = 64 and capability_hash !~ '[^0-9a-f]'),
  created_at timestamptz not null default now(),
  unique (request_type, request_id)
);
revoke all on table private.pfa_donor_refund_capabilities
  from public, anon, authenticated, pfa_payment_runtime;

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
as $pfa$
declare
  v_request_id uuid;
  v_request_type text;
  v_policy_version text;
  v_privacy_version text;
  v_amount bigint;
  v_consent jsonb;
  v_policy jsonb;
  v_phone text;
  v_email text;
  v_message text;
  v_idempotency_key uuid;
  v_payload_hash text;
  v_existing_type text;
  v_existing_hash text;
  v_existing_request_id uuid;
  v_refund_capability_hash text;
begin
  if jsonb_typeof(p_payload) <> 'object'
     or nullif(p_payload->>'idempotencyKey','') is null
     or coalesce(p_payload->>'privacyNoticeAccepted','false') <> 'true'
     or nullif(p_payload->>'policyVersion','') is null
     or nullif(p_payload->>'privacyNoticeVersion','') is null
     or nullif(p_payload->>'retentionScheduleId','') is null
     or nullif(p_payload->>'retentionEffectiveAt','') is null
     or length(coalesce(p_payload->>'refundCapabilityHash','')) <> 64
     or coalesce(p_payload->>'refundCapabilityHash','') ~ '[^0-9a-f]' then
    raise exception 'Invalid public donation submission evidence';
  end if;

  v_request_type := p_payload->>'requestType';
  v_idempotency_key := (p_payload->>'idempotencyKey')::uuid;
  v_payload_hash := encode(extensions.digest(convert_to((p_payload - 'idempotencyKey')::text, 'UTF8'), 'sha256'), 'hex');
  v_refund_capability_hash := p_payload->>'refundCapabilityHash';

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_idempotency_key::text, 0));
  select request_type, payload_hash, request_id
    into v_existing_type, v_existing_hash, v_existing_request_id
  from private.pfa_public_donation_request_idempotency
  where idempotency_key = v_idempotency_key;
  if found then
    if v_existing_type <> v_request_type or v_existing_hash <> v_payload_hash then
      raise exception using errcode = '22023', message = 'Donation idempotency key was reused with different request details';
    end if;
    return v_existing_request_id;
  end if;

  v_policy_version := p_payload->>'policyVersion';
  v_privacy_version := p_payload->>'privacyNoticeVersion';
  v_amount := (p_payload->>'amountPaise')::bigint;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Invalid donation amount';
  end if;

  select policy_document into v_policy
  from private.pfa_donation_policy_versions
  where policy_version = v_policy_version
    and active = true
    and effective_at <= now()
    and expires_at > now()
  for share;
  if v_policy is null
     or v_policy->>'version' <> v_policy_version
     or v_policy->>'privacyNoticeVersion' <> v_privacy_version
     or v_policy->>'retentionScheduleId' <> p_payload->>'retentionScheduleId'
     or v_policy->>'retentionEffectiveAt' <> p_payload->>'retentionEffectiveAt' then
    raise exception 'No matching active PFA donation policy';
  end if;
  if coalesce(jsonb_typeof(v_policy->'contactFields'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'consentRules'),'') <> 'array'
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'flexibleDonation'),'') <> 'object'
     or nullif(v_policy->'sponsorDay'->>'maxMessageLength','') is null
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'->'allowedCategories'),'') <> 'array'
     or nullif(v_policy->'flexibleDonation'->>'maxPurposeLength','') is null
     or nullif(v_policy->'flexibleDonation'->>'maxMessageLength','') is null then
    raise exception 'Active PFA donation policy is incomplete';
  end if;

  v_phone := nullif(p_payload->>'phone','');
  v_email := nullif(p_payload->>'email','');
  if nullif(trim(p_payload->>'donorName'),'') is null then
    raise exception 'Donor name is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'required' and v_phone is null then
    raise exception 'Phone number is required';
  end if;
  if v_policy->'contactFields'->>'email' = 'required' and v_email is null then
    raise exception 'Email address is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'not_collected' and v_phone is not null then
    raise exception 'Phone number is not permitted by policy';
  end if;
  if v_policy->'contactFields'->>'email' = 'not_collected' and v_email is not null then
    raise exception 'Email address is not permitted by policy';
  end if;

  v_message := nullif(p_payload->>'dedicationMessage','');
  if v_request_type = 'sponsor_day' then
    if v_amount < 100
       or coalesce((v_policy->'sponsorDay'->>'enabled')::boolean, false) is not true
       or coalesce(v_policy->'sponsorDay'->'allowedCategories' ? (p_payload->>'dedicationCategory'), false) is not true
       or length(coalesce(v_message,'')) > (v_policy->'sponsorDay'->>'maxMessageLength')::integer then
      raise exception 'Sponsor-a-Day request does not match active policy';
    end if;
  elsif v_request_type = 'flexible_donation' then
    if coalesce((v_policy->'flexibleDonation'->>'enabled')::boolean, false) is not true
       or v_amount < 100
       or length(coalesce(p_payload->>'purpose','')) > (v_policy->'flexibleDonation'->>'maxPurposeLength')::integer
       or length(coalesce(v_message,'')) > (v_policy->'flexibleDonation'->>'maxMessageLength')::integer then
      raise exception 'Flexible donation does not match active policy';
    end if;
  else
    raise exception 'Unsupported donation request type';
  end if;

  if jsonb_typeof(coalesce(p_payload->'consentEvents','[]'::jsonb)) <> 'array' then
    raise exception 'Invalid consent events';
  end if;
  for v_consent in
    select value from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb))
  loop
    if v_consent->>'policyVersion' <> v_policy_version
       or not exists (
         select 1 from jsonb_array_elements(v_policy->'consentRules') rule
         where rule->>'purpose' = v_consent->>'purpose'
           and rule->>'channel' = v_consent->>'channel'
           and rule->>'wordingVersion' = v_consent->>'wordingVersion'
       ) then
      raise exception 'Consent event is not approved by active policy';
    end if;
  end loop;
  if exists (
    select 1
    from jsonb_array_elements(v_policy->'consentRules') rule
    where coalesce((rule->>'required')::boolean, false)
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb)) event
        where event->>'purpose' = rule->>'purpose'
          and event->>'channel' = rule->>'channel'
          and event->>'wordingVersion' = rule->>'wordingVersion'
          and event->>'consented' = 'true'
      )
  ) then
    raise exception 'Required consent missing';
  end if;

  if v_request_type = 'sponsor_day' then
    insert into public.sponsor_day_requests (
      sponsorship_date, donor_name, phone, email, dedication_category,
      dedication_message, amount_paise, currency,
      privacy_notice_version, privacy_notice_accepted_at
    ) values (
      (p_payload->>'sponsorshipDate')::date,
      p_payload->>'donorName', v_phone,
      v_email, p_payload->>'dedicationCategory',
      nullif(p_payload->>'dedicationMessage',''), v_amount, 'INR',
      v_privacy_version, now()
    ) returning id into v_request_id;
  elsif v_request_type = 'flexible_donation' then
    insert into public.flexible_donation_requests (
      donor_name, phone, email, amount_paise, currency, purpose,
      dedication_message, privacy_notice_version, privacy_notice_accepted_at
    ) values (
      p_payload->>'donorName', v_phone,
      v_email, v_amount, 'INR',
      nullif(p_payload->>'purpose',''), nullif(p_payload->>'dedicationMessage',''),
      v_privacy_version, now()
    ) returning id into v_request_id;
  end if;

  insert into private.pfa_donor_refund_capabilities
    (request_type, request_id, capability_hash)
  values (v_request_type, v_request_id, v_refund_capability_hash);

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

  insert into private.pfa_public_donation_request_idempotency (
    idempotency_key, request_type, payload_hash, request_id
  ) values (v_idempotency_key, v_request_type, v_payload_hash, v_request_id);

  return v_request_id;
end;
$pfa$;

revoke all on function private.pfa_create_public_donation_request(jsonb) from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb) to pfa_payment_runtime;

commit;
),
  created_at timestamptz not null default now(),
  unique (request_type, request_id)
);
revoke all on table private.pfa_donor_refund_capabilities
  from public, anon, authenticated, pfa_payment_runtime;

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
as $pfa$
declare
  v_request_id uuid;
  v_request_type text;
  v_policy_version text;
  v_privacy_version text;
  v_amount bigint;
  v_consent jsonb;
  v_policy jsonb;
  v_phone text;
  v_email text;
  v_message text;
  v_idempotency_key uuid;
  v_payload_hash text;
  v_existing_type text;
  v_existing_hash text;
  v_existing_request_id uuid;
begin
  if jsonb_typeof(p_payload) <> 'object'
     or nullif(p_payload->>'idempotencyKey','') is null
     or coalesce(p_payload->>'privacyNoticeAccepted','false') <> 'true'
     or nullif(p_payload->>'policyVersion','') is null
     or nullif(p_payload->>'privacyNoticeVersion','') is null
     or nullif(p_payload->>'retentionScheduleId','') is null
     or nullif(p_payload->>'retentionEffectiveAt','') is null then
    raise exception 'Invalid public donation submission evidence';
  end if;

  v_request_type := p_payload->>'requestType';
  v_idempotency_key := (p_payload->>'idempotencyKey')::uuid;
  v_payload_hash := encode(extensions.digest(convert_to((p_payload - 'idempotencyKey')::text, 'UTF8'), 'sha256'), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_idempotency_key::text, 0));
  select request_type, payload_hash, request_id
    into v_existing_type, v_existing_hash, v_existing_request_id
  from private.pfa_public_donation_request_idempotency
  where idempotency_key = v_idempotency_key;
  if found then
    if v_existing_type <> v_request_type or v_existing_hash <> v_payload_hash then
      raise exception using errcode = '22023', message = 'Donation idempotency key was reused with different request details';
    end if;
    return v_existing_request_id;
  end if;

  v_policy_version := p_payload->>'policyVersion';
  v_privacy_version := p_payload->>'privacyNoticeVersion';
  v_amount := (p_payload->>'amountPaise')::bigint;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Invalid donation amount';
  end if;

  select policy_document into v_policy
  from private.pfa_donation_policy_versions
  where policy_version = v_policy_version
    and active = true
    and effective_at <= now()
    and expires_at > now()
  for share;
  if v_policy is null
     or v_policy->>'version' <> v_policy_version
     or v_policy->>'privacyNoticeVersion' <> v_privacy_version
     or v_policy->>'retentionScheduleId' <> p_payload->>'retentionScheduleId'
     or v_policy->>'retentionEffectiveAt' <> p_payload->>'retentionEffectiveAt' then
    raise exception 'No matching active PFA donation policy';
  end if;
  if coalesce(jsonb_typeof(v_policy->'contactFields'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'consentRules'),'') <> 'array'
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'flexibleDonation'),'') <> 'object'
     or nullif(v_policy->'sponsorDay'->>'maxMessageLength','') is null
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'->'allowedCategories'),'') <> 'array'
     or nullif(v_policy->'flexibleDonation'->>'maxPurposeLength','') is null
     or nullif(v_policy->'flexibleDonation'->>'maxMessageLength','') is null then
    raise exception 'Active PFA donation policy is incomplete';
  end if;

  v_phone := nullif(p_payload->>'phone','');
  v_email := nullif(p_payload->>'email','');
  if nullif(trim(p_payload->>'donorName'),'') is null then
    raise exception 'Donor name is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'required' and v_phone is null then
    raise exception 'Phone number is required';
  end if;
  if v_policy->'contactFields'->>'email' = 'required' and v_email is null then
    raise exception 'Email address is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'not_collected' and v_phone is not null then
    raise exception 'Phone number is not permitted by policy';
  end if;
  if v_policy->'contactFields'->>'email' = 'not_collected' and v_email is not null then
    raise exception 'Email address is not permitted by policy';
  end if;

  v_message := nullif(p_payload->>'dedicationMessage','');
  if v_request_type = 'sponsor_day' then
    if v_amount < 100
       or coalesce((v_policy->'sponsorDay'->>'enabled')::boolean, false) is not true
       or coalesce(v_policy->'sponsorDay'->'allowedCategories' ? (p_payload->>'dedicationCategory'), false) is not true
       or length(coalesce(v_message,'')) > (v_policy->'sponsorDay'->>'maxMessageLength')::integer then
      raise exception 'Sponsor-a-Day request does not match active policy';
    end if;
  elsif v_request_type = 'flexible_donation' then
    if coalesce((v_policy->'flexibleDonation'->>'enabled')::boolean, false) is not true
       or v_amount < 100
       or length(coalesce(p_payload->>'purpose','')) > (v_policy->'flexibleDonation'->>'maxPurposeLength')::integer
       or length(coalesce(v_message,'')) > (v_policy->'flexibleDonation'->>'maxMessageLength')::integer then
      raise exception 'Flexible donation does not match active policy';
    end if;
  else
    raise exception 'Unsupported donation request type';
  end if;

  if jsonb_typeof(coalesce(p_payload->'consentEvents','[]'::jsonb)) <> 'array' then
    raise exception 'Invalid consent events';
  end if;
  for v_consent in
    select value from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb))
  loop
    if v_consent->>'policyVersion' <> v_policy_version
       or not exists (
         select 1 from jsonb_array_elements(v_policy->'consentRules') rule
         where rule->>'purpose' = v_consent->>'purpose'
           and rule->>'channel' = v_consent->>'channel'
           and rule->>'wordingVersion' = v_consent->>'wordingVersion'
       ) then
      raise exception 'Consent event is not approved by active policy';
    end if;
  end loop;
  if exists (
    select 1
    from jsonb_array_elements(v_policy->'consentRules') rule
    where coalesce((rule->>'required')::boolean, false)
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb)) event
        where event->>'purpose' = rule->>'purpose'
          and event->>'channel' = rule->>'channel'
          and event->>'wordingVersion' = rule->>'wordingVersion'
          and event->>'consented' = 'true'
      )
  ) then
    raise exception 'Required consent missing';
  end if;

  if v_request_type = 'sponsor_day' then
    insert into public.sponsor_day_requests (
      sponsorship_date, donor_name, phone, email, dedication_category,
      dedication_message, amount_paise, currency,
      privacy_notice_version, privacy_notice_accepted_at
    ) values (
      (p_payload->>'sponsorshipDate')::date,
      p_payload->>'donorName', v_phone,
      v_email, p_payload->>'dedicationCategory',
      nullif(p_payload->>'dedicationMessage',''), v_amount, 'INR',
      v_privacy_version, now()
    ) returning id into v_request_id;
  elsif v_request_type = 'flexible_donation' then
    insert into public.flexible_donation_requests (
      donor_name, phone, email, amount_paise, currency, purpose,
      dedication_message, privacy_notice_version, privacy_notice_accepted_at
    ) values (
      p_payload->>'donorName', v_phone,
      v_email, v_amount, 'INR',
      nullif(p_payload->>'purpose',''), nullif(p_payload->>'dedicationMessage',''),
      v_privacy_version, now()
    ) returning id into v_request_id;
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

  insert into private.pfa_public_donation_request_idempotency (
    idempotency_key, request_type, payload_hash, request_id
  ) values (v_idempotency_key, v_request_type, v_payload_hash, v_request_id);

  return v_request_id;
end;
$pfa$;

revoke all on function private.pfa_create_public_donation_request(jsonb) from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb) to pfa_payment_runtime;

commit;
 then
    raise exception 'Invalid public donation submission evidence';
  end if;

  v_request_type := p_payload->>'requestType';
  v_idempotency_key := (p_payload->>'idempotencyKey')::uuid;
  v_payload_hash := encode(extensions.digest(convert_to((p_payload - 'idempotencyKey')::text, 'UTF8'), 'sha256'), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_idempotency_key::text, 0));
  select request_type, payload_hash, request_id
    into v_existing_type, v_existing_hash, v_existing_request_id
  from private.pfa_public_donation_request_idempotency
  where idempotency_key = v_idempotency_key;
  if found then
    if v_existing_type <> v_request_type or v_existing_hash <> v_payload_hash then
      raise exception using errcode = '22023', message = 'Donation idempotency key was reused with different request details';
    end if;
    return v_existing_request_id;
  end if;

  v_policy_version := p_payload->>'policyVersion';
  v_privacy_version := p_payload->>'privacyNoticeVersion';
  v_amount := (p_payload->>'amountPaise')::bigint;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Invalid donation amount';
  end if;

  select policy_document into v_policy
  from private.pfa_donation_policy_versions
  where policy_version = v_policy_version
    and active = true
    and effective_at <= now()
    and expires_at > now()
  for share;
  if v_policy is null
     or v_policy->>'version' <> v_policy_version
     or v_policy->>'privacyNoticeVersion' <> v_privacy_version
     or v_policy->>'retentionScheduleId' <> p_payload->>'retentionScheduleId'
     or v_policy->>'retentionEffectiveAt' <> p_payload->>'retentionEffectiveAt' then
    raise exception 'No matching active PFA donation policy';
  end if;
  if coalesce(jsonb_typeof(v_policy->'contactFields'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'consentRules'),'') <> 'array'
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'flexibleDonation'),'') <> 'object'
     or nullif(v_policy->'sponsorDay'->>'maxMessageLength','') is null
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'->'allowedCategories'),'') <> 'array'
     or nullif(v_policy->'flexibleDonation'->>'maxPurposeLength','') is null
     or nullif(v_policy->'flexibleDonation'->>'maxMessageLength','') is null then
    raise exception 'Active PFA donation policy is incomplete';
  end if;

  v_phone := nullif(p_payload->>'phone','');
  v_email := nullif(p_payload->>'email','');
  if nullif(trim(p_payload->>'donorName'),'') is null then
    raise exception 'Donor name is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'required' and v_phone is null then
    raise exception 'Phone number is required';
  end if;
  if v_policy->'contactFields'->>'email' = 'required' and v_email is null then
    raise exception 'Email address is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'not_collected' and v_phone is not null then
    raise exception 'Phone number is not permitted by policy';
  end if;
  if v_policy->'contactFields'->>'email' = 'not_collected' and v_email is not null then
    raise exception 'Email address is not permitted by policy';
  end if;

  v_message := nullif(p_payload->>'dedicationMessage','');
  if v_request_type = 'sponsor_day' then
    if v_amount < 100
       or coalesce((v_policy->'sponsorDay'->>'enabled')::boolean, false) is not true
       or coalesce(v_policy->'sponsorDay'->'allowedCategories' ? (p_payload->>'dedicationCategory'), false) is not true
       or length(coalesce(v_message,'')) > (v_policy->'sponsorDay'->>'maxMessageLength')::integer then
      raise exception 'Sponsor-a-Day request does not match active policy';
    end if;
  elsif v_request_type = 'flexible_donation' then
    if coalesce((v_policy->'flexibleDonation'->>'enabled')::boolean, false) is not true
       or v_amount < 100
       or length(coalesce(p_payload->>'purpose','')) > (v_policy->'flexibleDonation'->>'maxPurposeLength')::integer
       or length(coalesce(v_message,'')) > (v_policy->'flexibleDonation'->>'maxMessageLength')::integer then
      raise exception 'Flexible donation does not match active policy';
    end if;
  else
    raise exception 'Unsupported donation request type';
  end if;

  if jsonb_typeof(coalesce(p_payload->'consentEvents','[]'::jsonb)) <> 'array' then
    raise exception 'Invalid consent events';
  end if;
  for v_consent in
    select value from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb))
  loop
    if v_consent->>'policyVersion' <> v_policy_version
       or not exists (
         select 1 from jsonb_array_elements(v_policy->'consentRules') rule
         where rule->>'purpose' = v_consent->>'purpose'
           and rule->>'channel' = v_consent->>'channel'
           and rule->>'wordingVersion' = v_consent->>'wordingVersion'
       ) then
      raise exception 'Consent event is not approved by active policy';
    end if;
  end loop;
  if exists (
    select 1
    from jsonb_array_elements(v_policy->'consentRules') rule
    where coalesce((rule->>'required')::boolean, false)
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb)) event
        where event->>'purpose' = rule->>'purpose'
          and event->>'channel' = rule->>'channel'
          and event->>'wordingVersion' = rule->>'wordingVersion'
          and event->>'consented' = 'true'
      )
  ) then
    raise exception 'Required consent missing';
  end if;

  if v_request_type = 'sponsor_day' then
    insert into public.sponsor_day_requests (
      sponsorship_date, donor_name, phone, email, dedication_category,
      dedication_message, amount_paise, currency,
      privacy_notice_version, privacy_notice_accepted_at
    ) values (
      (p_payload->>'sponsorshipDate')::date,
      p_payload->>'donorName', v_phone,
      v_email, p_payload->>'dedicationCategory',
      nullif(p_payload->>'dedicationMessage',''), v_amount, 'INR',
      v_privacy_version, now()
    ) returning id into v_request_id;
  elsif v_request_type = 'flexible_donation' then
    insert into public.flexible_donation_requests (
      donor_name, phone, email, amount_paise, currency, purpose,
      dedication_message, privacy_notice_version, privacy_notice_accepted_at
    ) values (
      p_payload->>'donorName', v_phone,
      v_email, v_amount, 'INR',
      nullif(p_payload->>'purpose',''), nullif(p_payload->>'dedicationMessage',''),
      v_privacy_version, now()
    ) returning id into v_request_id;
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

  insert into private.pfa_public_donation_request_idempotency (
    idempotency_key, request_type, payload_hash, request_id
  ) values (v_idempotency_key, v_request_type, v_payload_hash, v_request_id);

  return v_request_id;
end;
$pfa$;

revoke all on function private.pfa_create_public_donation_request(jsonb) from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb) to pfa_payment_runtime;

commit;
),
  created_at timestamptz not null default now(),
  unique (request_type, request_id)
);
revoke all on table private.pfa_donor_refund_capabilities
  from public, anon, authenticated, pfa_payment_runtime;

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
as $pfa$
declare
  v_request_id uuid;
  v_request_type text;
  v_policy_version text;
  v_privacy_version text;
  v_amount bigint;
  v_consent jsonb;
  v_policy jsonb;
  v_phone text;
  v_email text;
  v_message text;
  v_idempotency_key uuid;
  v_payload_hash text;
  v_existing_type text;
  v_existing_hash text;
  v_existing_request_id uuid;
begin
  if jsonb_typeof(p_payload) <> 'object'
     or nullif(p_payload->>'idempotencyKey','') is null
     or coalesce(p_payload->>'privacyNoticeAccepted','false') <> 'true'
     or nullif(p_payload->>'policyVersion','') is null
     or nullif(p_payload->>'privacyNoticeVersion','') is null
     or nullif(p_payload->>'retentionScheduleId','') is null
     or nullif(p_payload->>'retentionEffectiveAt','') is null then
    raise exception 'Invalid public donation submission evidence';
  end if;

  v_request_type := p_payload->>'requestType';
  v_idempotency_key := (p_payload->>'idempotencyKey')::uuid;
  v_payload_hash := encode(extensions.digest(convert_to((p_payload - 'idempotencyKey')::text, 'UTF8'), 'sha256'), 'hex');

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_idempotency_key::text, 0));
  select request_type, payload_hash, request_id
    into v_existing_type, v_existing_hash, v_existing_request_id
  from private.pfa_public_donation_request_idempotency
  where idempotency_key = v_idempotency_key;
  if found then
    if v_existing_type <> v_request_type or v_existing_hash <> v_payload_hash then
      raise exception using errcode = '22023', message = 'Donation idempotency key was reused with different request details';
    end if;
    return v_existing_request_id;
  end if;

  v_policy_version := p_payload->>'policyVersion';
  v_privacy_version := p_payload->>'privacyNoticeVersion';
  v_amount := (p_payload->>'amountPaise')::bigint;
  if v_amount is null or v_amount <= 0 then
    raise exception 'Invalid donation amount';
  end if;

  select policy_document into v_policy
  from private.pfa_donation_policy_versions
  where policy_version = v_policy_version
    and active = true
    and effective_at <= now()
    and expires_at > now()
  for share;
  if v_policy is null
     or v_policy->>'version' <> v_policy_version
     or v_policy->>'privacyNoticeVersion' <> v_privacy_version
     or v_policy->>'retentionScheduleId' <> p_payload->>'retentionScheduleId'
     or v_policy->>'retentionEffectiveAt' <> p_payload->>'retentionEffectiveAt' then
    raise exception 'No matching active PFA donation policy';
  end if;
  if coalesce(jsonb_typeof(v_policy->'contactFields'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'consentRules'),'') <> 'array'
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'),'') <> 'object'
     or coalesce(jsonb_typeof(v_policy->'flexibleDonation'),'') <> 'object'
     or nullif(v_policy->'sponsorDay'->>'maxMessageLength','') is null
     or coalesce(jsonb_typeof(v_policy->'sponsorDay'->'allowedCategories'),'') <> 'array'
     or nullif(v_policy->'flexibleDonation'->>'maxPurposeLength','') is null
     or nullif(v_policy->'flexibleDonation'->>'maxMessageLength','') is null then
    raise exception 'Active PFA donation policy is incomplete';
  end if;

  v_phone := nullif(p_payload->>'phone','');
  v_email := nullif(p_payload->>'email','');
  if nullif(trim(p_payload->>'donorName'),'') is null then
    raise exception 'Donor name is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'required' and v_phone is null then
    raise exception 'Phone number is required';
  end if;
  if v_policy->'contactFields'->>'email' = 'required' and v_email is null then
    raise exception 'Email address is required';
  end if;
  if v_policy->'contactFields'->>'phone' = 'not_collected' and v_phone is not null then
    raise exception 'Phone number is not permitted by policy';
  end if;
  if v_policy->'contactFields'->>'email' = 'not_collected' and v_email is not null then
    raise exception 'Email address is not permitted by policy';
  end if;

  v_message := nullif(p_payload->>'dedicationMessage','');
  if v_request_type = 'sponsor_day' then
    if v_amount < 100
       or coalesce((v_policy->'sponsorDay'->>'enabled')::boolean, false) is not true
       or coalesce(v_policy->'sponsorDay'->'allowedCategories' ? (p_payload->>'dedicationCategory'), false) is not true
       or length(coalesce(v_message,'')) > (v_policy->'sponsorDay'->>'maxMessageLength')::integer then
      raise exception 'Sponsor-a-Day request does not match active policy';
    end if;
  elsif v_request_type = 'flexible_donation' then
    if coalesce((v_policy->'flexibleDonation'->>'enabled')::boolean, false) is not true
       or v_amount < 100
       or length(coalesce(p_payload->>'purpose','')) > (v_policy->'flexibleDonation'->>'maxPurposeLength')::integer
       or length(coalesce(v_message,'')) > (v_policy->'flexibleDonation'->>'maxMessageLength')::integer then
      raise exception 'Flexible donation does not match active policy';
    end if;
  else
    raise exception 'Unsupported donation request type';
  end if;

  if jsonb_typeof(coalesce(p_payload->'consentEvents','[]'::jsonb)) <> 'array' then
    raise exception 'Invalid consent events';
  end if;
  for v_consent in
    select value from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb))
  loop
    if v_consent->>'policyVersion' <> v_policy_version
       or not exists (
         select 1 from jsonb_array_elements(v_policy->'consentRules') rule
         where rule->>'purpose' = v_consent->>'purpose'
           and rule->>'channel' = v_consent->>'channel'
           and rule->>'wordingVersion' = v_consent->>'wordingVersion'
       ) then
      raise exception 'Consent event is not approved by active policy';
    end if;
  end loop;
  if exists (
    select 1
    from jsonb_array_elements(v_policy->'consentRules') rule
    where coalesce((rule->>'required')::boolean, false)
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_payload->'consentEvents','[]'::jsonb)) event
        where event->>'purpose' = rule->>'purpose'
          and event->>'channel' = rule->>'channel'
          and event->>'wordingVersion' = rule->>'wordingVersion'
          and event->>'consented' = 'true'
      )
  ) then
    raise exception 'Required consent missing';
  end if;

  if v_request_type = 'sponsor_day' then
    insert into public.sponsor_day_requests (
      sponsorship_date, donor_name, phone, email, dedication_category,
      dedication_message, amount_paise, currency,
      privacy_notice_version, privacy_notice_accepted_at
    ) values (
      (p_payload->>'sponsorshipDate')::date,
      p_payload->>'donorName', v_phone,
      v_email, p_payload->>'dedicationCategory',
      nullif(p_payload->>'dedicationMessage',''), v_amount, 'INR',
      v_privacy_version, now()
    ) returning id into v_request_id;
  elsif v_request_type = 'flexible_donation' then
    insert into public.flexible_donation_requests (
      donor_name, phone, email, amount_paise, currency, purpose,
      dedication_message, privacy_notice_version, privacy_notice_accepted_at
    ) values (
      p_payload->>'donorName', v_phone,
      v_email, v_amount, 'INR',
      nullif(p_payload->>'purpose',''), nullif(p_payload->>'dedicationMessage',''),
      v_privacy_version, now()
    ) returning id into v_request_id;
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

  insert into private.pfa_public_donation_request_idempotency (
    idempotency_key, request_type, payload_hash, request_id
  ) values (v_idempotency_key, v_request_type, v_payload_hash, v_request_id);

  return v_request_id;
end;
$pfa$;

revoke all on function private.pfa_create_public_donation_request(jsonb) from public, anon, authenticated;
grant usage on schema private to pfa_payment_runtime;
grant execute on function private.pfa_create_public_donation_request(jsonb) to pfa_payment_runtime;

commit;
