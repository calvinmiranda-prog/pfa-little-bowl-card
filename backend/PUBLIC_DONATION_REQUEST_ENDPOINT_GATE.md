# Public donation-request endpoint gate

Status: implemented in the isolated backend branch, but fail-closed and not deployed. The v4 SQL and public-intake function remain review drafts and have not been installed in the PFA Supabase project.

## Why this is a separate gate

The payment backend can create Razorpay orders only for an existing donation request. The current branch does not yet have a trusted public request-creation write path. The v4 schema deliberately revokes direct table access from anon/authenticated and the runtime role draft does not grant request-table INSERT. Do not work around this by granting broad INSERT or by using Supabase service_role as the ordinary backend identity.

## Implemented public API contract

- `GET /api/donations/policy` — returns the active policy only when complete, effective and unexpired; otherwise fails closed.
- `POST /api/donations/requests` — accepts `requestType` (`sponsor_day` or `flexible_donation`) and the policy-approved request fields. It requires a UUID `Idempotency-Key`, enforces JSON, configured public-site Origin and rate limiting, and returns an opaque request UUID only after the atomic database function commits.

The route returns 503 when a complete approved policy is unavailable. It has not been enabled against PFA production.

### Sponsor-a-Day

The browser may submit:
- sponsorship date (`YYYY-MM-DD`)
- donor name and contact fields allowed by the approved contact policy
- dedication category and message allowed by the approved content policy
- privacy-notice acknowledgement and only the specifically approved consent events

The browser must not submit amount or currency. The server must resolve the fixed amount from an explicit PFA-approved policy version. The database write must atomically persist the request and approved consent events. The route remains disabled until PFA has decided date capacity/multiple-sponsor behavior, contact requirements, privacy notice/version, consent purposes/channels and retention.

### Flexible donation

The browser may submit:
- donor name and contact fields allowed by the approved contact policy
- amount in integer paise
- purpose/dedication fields allowed by the approved content policy
- privacy-notice acknowledgement and only the specifically approved consent events

The server must validate the amount against PFA-approved minimum, maximum and increment values and set currency to INR. No client-supplied currency or amount outside that policy is accepted. The same contact, privacy, consent and retention gates apply.

## Required server policy object

The application must require a complete, versioned policy object at runtime. At minimum it must contain:
- an explicit active policy version and privacy-notice version;
- sponsor-day fixed amount in positive integer paise;
- flexible-donation minimum, maximum and increment in positive integer paise;
- explicit sponsor-date capacity mode (unrestricted only if PFA expressly approves it, otherwise a positive capacity);
- explicit required/optional contact-field rules;
- allowed dedication categories and maximum message lengths;
- explicit consent purposes, channels, wording/version and whether each is optional or required;
- retention schedule identifier and effective date.

Missing, malformed, contradictory or expired policy must disable both routes. Do not supply defaults that silently decide PFA policy.

## Implemented review-draft persistence boundary

The isolated branch includes `private.pfa_create_public_donation_request(jsonb)` and a narrow writer. The function is still a review draft and must be reconciled with PFA's final approved migration before any live use. It must:
1. validate the policy version and all request fields server-side;
2. insert exactly one request into the correct request table;
3. insert the approved consent events in the same transaction;
4. enforce date capacity atomically if a capacity limit is approved;
5. return only the opaque request ID and non-sensitive display status;
6. never accept amount/currency for Sponsor-a-Day from the client;
7. never trust a client-provided actor, payment state, receipt, or acknowledgement;
8. be callable only by the dedicated backend principal with narrowly scoped privileges.

Do not grant broad donor-table INSERT/UPDATE privileges to anon, authenticated, or a general-purpose runtime role. Do not use a Supabase service-role key as a shortcut.

## Tests required before enabling

- no policy / incomplete policy / invalid policy -> 503, no database call;
- absent writer / database failure -> no success response;
- unknown fields, malformed dates, invalid contact fields, oversized text -> 400;
- sponsor amount and currency are derived only from policy;
- flexible amount boundaries and increment are enforced in paise;
- date capacity is concurrency-safe if configured;
- consent records match only approved purposes/channels and are atomic with request creation;
- foreign Origin, missing Origin, rate limit and malformed JSON behavior;
- no donor PII, policy secrets or internal database errors in responses/logs;
- public response contains no donor identity or internal payment details;
- all tests run against disposable PostgreSQL with the exact proposed restricted backend role.

## Explicit non-actions

This contract does not authorise a Supabase migration, production role/grant change, login-principal creation, Razorpay credential setup, deployment, DNS change, PR merge or live checkout activation. Those remain separate approval gates.
