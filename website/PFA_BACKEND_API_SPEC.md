# PFA Little Bowl — Backend API Specification

**Status:** Development specification only. No API has been deployed or connected to live PFA data.  
**Target:** A dedicated PFA backend and Supabase project, separate from all Sunfleurs projects.  
**Public website:** `https://pfa.sunfleurs.com`  
**Development branch:** `pfa-main-website`

## 1. Purpose and scope

Define the server-side contract for the PFA Little Bowl public forms, day-sponsorship calendar, flexible donations, payment verification, acknowledgements, reminders, communications and staff administration.

This specification preserves the journeys documented in the Little Bowl migration specification. Current working rules approved by the user are ₹4,000 per Sponsor-a-Day request and a flexible donation minimum of ₹100 with no maximum. PFA's final operational confirmation and approved public wording are still required before launch. The server must enforce these rules from trusted configuration, not browser-supplied amounts.

## 2. Non-negotiable security rules

- Use a dedicated PFA Supabase project. Never connect PFA endpoints to either Sunfleurs project.
- Browser code may use only the Supabase publishable/anon key where needed; never expose service-role keys, gateway secrets, webhook secrets or provider tokens.
- Public endpoints accept narrowly validated submissions. They do not expose donor, payment, acknowledgement, consent, reminder or webhook tables for general reads.
- All staff endpoints require authenticated PFA staff identity, active status and server-side role checks.
- RLS remains enabled on all exposed tables. Server endpoints must not rely on browser-supplied roles or organisation identifiers.
- Treat every payment as unverified until server-side gateway verification succeeds or an authorised finance user verifies an offline payment.
- Webhook processing must be signature-verified, idempotent and safe against replay.
- Record sensitive administrative actions in the audit log.
- Apply rate limits, request size limits, input validation, abuse protection and safe error messages.
- Do not log full card data, secrets, access tokens or unnecessary personal information.

## 3. API conventions

Base path: `/api/v1`

- JSON request and response bodies, except webhook endpoints which accept the provider's required raw request body for signature verification.
- Timestamps are ISO 8601 UTC.
- Currency amounts are integer paise. Example: ₹4,000 = `400000`.
- IDs are UUIDs unless the payment provider supplies its own identifier.
- Use HTTPS only.
- Return a request/correlation ID for support and audit tracing.
- Public submission endpoints should return only a request reference and next-step information, never a private record or database identifier that grants access.

### Standard error shape

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Please check the submitted details.",
    "request_id": "server-generated-correlation-id"
  }
}
```

Do not return SQL errors, stack traces, secrets or internal provider payloads to the browser.

## 4. Public endpoints

### 4.1 Health check

`GET /api/v1/health`

Purpose: deployment health only. Do not expose database hostnames, credentials, internal configuration or detailed infrastructure information.

Success: `200`

```json
{ "status": "ok" }
```

### 4.2 Calendar availability

`GET /api/v1/calendar?month=YYYY-MM`

Purpose: return public calendar availability for the requested month.

Response contains only date and public availability state, for example:

```json
{
  "month": "2027-01",
  "days": [
    { "date": "2027-01-01", "availability": "available" },
    { "date": "2027-01-02", "availability": "unavailable" }
  ]
}
```

Do not return donor names, dedication messages, contact details, payment references or private request IDs. The definition of unavailable/fully sponsored must follow PFA's approved one-sponsor or multiple-sponsor policy. Until that policy is decided, the calendar must not imply a confirmed reservation.

### 4.3 Create sponsor-a-day request

`POST /api/v1/sponsor-day-requests`

Validated input fields:
- `sponsorship_date` — date in YYYY-MM-DD.
- `donor_name` — required, length-limited.
- `phone` and `email` — optional individually, with format validation.
- `dedication_category` — memorial, birthday, anniversary or general, subject to PFA approval.
- `dedication_message` — optional, length-limited and safely stored.
- `communication_consents` — explicit purpose/channel choices; no default opt-in.

Server responsibilities:
1. Validate date, form fields, approved amount and date policy.
2. Apply rate limiting and abuse checks.
3. Check availability and concurrency in a database transaction.
4. Store a pending request.
5. Record consent only for explicitly selected channel/purpose combinations.
6. Return a safe public reference and the next step.

Never trust a price, payment status, acknowledgement status or staff role supplied by the browser. The server determines the payable amount from approved configuration.

### 4.4 Create flexible donation request

`POST /api/v1/donation-requests`

Validated input fields:
- `donor_name` — required.
- `phone`, `email` — optional individually.
- `amount_paise` — required and checked against PFA-approved minimum/maximum.
- `purpose`, `dedication_message` — optional, length-limited.
- `communication_consents` — explicit choices only.

Server enforces the ₹100 minimum and no maximum from server-side configuration, stores a pending request and returns a safe public reference. Do not impose a ceiling or trust browser-supplied amounts; PFA must confirm final operational wording before launch.

### 4.5 Start online payment

`POST /api/v1/payment-orders`

Input: a public request reference and an approved payment method/provider selection. The server must look up the request, calculate the amount itself, create the gateway order and store the provider order reference.

Response may include only the gateway's intended checkout parameters and a short-lived opaque reference. Never return gateway secrets or allow the browser to choose the amount to be charged.

### 4.6 Public request status

`GET /api/v1/requests/{public_reference}/status`

Optional endpoint only if PFA needs a donor-facing status page. Use a high-entropy, revocable token or equivalent proof of possession; do not use sequential IDs or phone/email alone. Return only minimal status fields. Add rate limiting and avoid revealing whether arbitrary references exist.

## 5. Payment gateway webhook

`POST /api/v1/webhooks/{provider}`

Implementation requirements:
1. Capture the exact raw request body required by the provider's signature scheme.
2. Verify signature using a server-side secret before trusting event content.
3. Persist provider event ID with a unique constraint; repeated event IDs must not cause repeated processing.
4. Retrieve/verify the transaction with the provider API where required.
5. Match provider order ID, expected amount, currency and PFA request.
6. Reject mismatches, invalid signatures and unexpected state transitions.
7. Update payment state transactionally.
8. Create the acknowledgement once only after verified payment.
9. Queue permitted notifications only after the payment transition commits.
10. Store a redacted event payload and processing result for audit.

Return the provider-required success/failure response. Never mark paid because a browser returns to a success URL.

### Payment state model

- `created`
- `pending`
- `verified_paid`
- `failed`
- `refunded`
- `verification_required`

A refund must be represented as a separate verified state transition with provider reference and audit entry. Do not overwrite historical payment evidence.

## 6. Offline payment verification

`POST /api/v1/admin/payments/{payment_id}/verify-offline`

Roles: finance, owner or admin (PFA to approve exact role allocation).

Required input:
- `payment_method`: upi_offline, bank_transfer, cash or other.
- `reference_note`: required for traceability, with method-specific validation.
- `confirmed_amount_paise`: amount actually verified.

Server checks:
- authenticated active staff profile and permitted role;
- payment is eligible for offline verification and not already verified/refunded;
- verified amount matches the expected amount or is explicitly escalated for exception review;
- audit entry records actor, previous state, new state, timestamp and reference.

No support or viewer role may verify a payment. Do not accept a screenshot alone as authoritative proof.

## 7. Acknowledgements

### Issue or retrieve acknowledgement

`GET /api/v1/admin/acknowledgements/{acknowledgement_id}`

Roles: owner, admin, finance or support, subject to PFA approval.

Acknowledgement issuance is triggered only by the successful verified-payment transaction. Enforce one acknowledgement per qualifying payment unless PFA explicitly approves a replacement/reissue workflow. Keep unique acknowledgement numbers and audit every reissue.

The document may contain donor name, amount, payment date, transaction reference, purpose, unique acknowledgement number and approved PFA identity details. Do not include 80G/tax-deduction claims until eligibility and exact wording are confirmed by PFA.

## 8. Consent and reminders

### Update communication preference

`POST /api/v1/requests/{request_reference}/consents`

Record channel, purpose, consent state, timestamp, source and policy version. A withdrawal must be recorded and take effect promptly. Never infer consent from an existing phone number, email address, donation or previous unrelated communication.

### Admin reminder queue

- `GET /api/v1/admin/reminders`
- `POST /api/v1/admin/reminders/{reminder_id}/pause`
- `POST /api/v1/admin/reminders/{reminder_id}/cancel`
- `POST /api/v1/admin/reminders/{reminder_id}/retry`

Roles: owner, admin or support for permitted communication tasks. A retry must re-check consent, opt-out, request/payment state and duplicate-send protection at send time.

Reminder types:
- payment follow-up;
- sponsorship day;
- annual remembrance.

Annual remembrance is strictly opt-in. A reminder queue entry is not permission to send: consent must be checked immediately before delivery. Maintain delivery attempts and provider message IDs without storing unnecessary message content.

## 9. Admin endpoints

All routes below require authenticated PFA staff and server-side role enforcement.

- `GET /api/v1/admin/requests` — search/filter sponsorship and donation requests.
- `GET /api/v1/admin/requests/{id}` — authorised detail view.
- `PATCH /api/v1/admin/requests/{id}` — limited status/operational updates with audit.
- `GET /api/v1/admin/payments` — finance/owner/admin read access.
- `GET /api/v1/admin/acknowledgements` — authorised acknowledgement search.
- `GET /api/v1/admin/consents` — authorised consent and opt-out review.
- `GET /api/v1/admin/reminders` — authorised reminder queue.
- `GET /api/v1/admin/audit-log` — owner/admin access; read-only.
- `GET /api/v1/admin/exports` — controlled export, with role checks, audit and data minimisation.

No endpoint should permit arbitrary table names, arbitrary SQL, unrestricted mass updates or deletion of financial evidence.

## 10. Role matrix (proposed; PFA approval required)

| Capability | Owner | Admin | Finance | Support | Viewer |
|---|---:|---:|---:|---:|---:|
| View requests | Yes | Yes | Yes | Yes | Yes |
| Edit operational request fields | Yes | Yes | Limited | Limited | No |
| View payment records | Yes | Yes | Yes | No | Limited |
| Verify offline payment | Yes | Yes | Yes | No | No |
| Manage acknowledgements | Yes | Yes | Yes | Limited | No |
| Manage communication/reminders | Yes | Yes | No | Yes | No |
| Manage staff roles | Yes | Approved scope | No | No | No |
| View audit log | Yes | Yes | No | No | No |
| Export donor/payment data | Yes | Approved scope | Finance scope | No | No |

“Limited” permissions must be defined as specific fields/actions in implementation, not treated as blanket edit access. PFA must nominate actual staff and approve this matrix before account creation.

## 11. Legacy AppDeploy compatibility and migration

The legacy project documented these reference routes: `/api/_healthcheck`, `/api/calendar?month=YYYY-MM`, `/api/requests`, `/api/donations`, admin notification subscribe/unsubscribe routes, admin listing routes and admin update routes.

These are migration references only. Before any cutover:
1. Export current records from the authorised AppDeploy admin workflow.
2. Verify source schemas and current route behaviour.
3. Map old records to the new PFA schema.
4. Preserve original IDs as migration reference fields where appropriate.
5. Reconcile record counts, dates, amounts, donor details and payment states with PFA.
6. Import into the dedicated PFA project and verify.
7. Run parallel acceptance tests.
8. Obtain explicit PFA approval before switching public links or DNS.
9. Keep the old service available until reconciliation and cutover are signed off.

## 12. Acceptance test checklist

- [ ] Public user cannot read any donor, payment, acknowledgement, consent or reminder record.
- [ ] Public submission rejects malformed, oversized and abusive requests.
- [ ] Server controls price and donation limits.
- [ ] Calendar returns no personal donor information.
- [ ] Concurrent sponsor requests cannot violate PFA's approved date policy.
- [ ] Payment success is accepted only after valid server-side verification.
- [ ] Invalid signature, amount mismatch, currency mismatch and replayed webhook are rejected safely.
- [ ] Duplicate webhook delivery cannot duplicate payment or acknowledgement.
- [ ] Offline payment verification is restricted to approved roles and audited.
- [ ] Acknowledgement cannot be issued for pending, failed or refunded payment.
- [ ] Consent withdrawal suppresses subsequent messages.
- [ ] Annual remembrance is sent only with explicit opt-in.
- [ ] Admin roles cannot exceed their approved capabilities.
- [ ] Export is authorised, minimised and audited.
- [ ] Legacy records are reconciled before cutover.
- [ ] Mobile share link opens the actual shareable card, not only the homepage.

## 13. Decisions required before production

PFA must approve:
- day-sponsorship price and one/multiple sponsor date policy;
- flexible donation minimum, maximum and permitted purposes;
- payment gateway and merchant account;
- accepted offline payment methods and verification staff;
- acknowledgement template and tax/80G wording, if any;
- communication consent wording and reminder schedule;
- administrator names and role assignments;
- retention, deletion and privacy notice requirements.

## 14. Implementation gate

This is an API contract, not a running backend. No live API, payment gateway, WhatsApp provider, email provider, database or PFA data has been connected. Implementation begins only after a dedicated PFA Supabase project is provisioned and the above decisions are approved. Keep the existing Little Bowl AppDeploy service and card untouched until migration, testing, reconciliation and explicit cutover approval are complete.
