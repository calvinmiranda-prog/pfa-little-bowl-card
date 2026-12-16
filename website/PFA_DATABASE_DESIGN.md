# PFA Platform — Database Design Draft

**Status:** Design only. Not deployed or tested against a live database.
**Target:** Dedicated People for Animals (PFA) Supabase project, separate from all Sunfleurs projects.
**Region preference:** Mumbai (ap-south-1), subject to availability.

## Design principles
- Keep all PFA donor, rescue, sponsorship and operational records inside the PFA project.
- Public pages may create enquiries and pending requests, but cannot read private donor or payment records.
- A payment is never considered successful because of a browser redirect or client-side message.
- Only a verified gateway webhook or an authorised administrator can confirm an offline payment.
- Store the minimum personal information required; do not expose phone numbers, email addresses or dedication notes publicly.
- Keep an audit trail for payment verification, refunds, administrative edits and acknowledgement issuance.
- Use server-side service credentials only. Never place a Supabase service-role key or gateway secret in browser code.

## Proposed tables

### 1. admin_profiles
PFA administrator identity and role, linked to Supabase Auth.
- user_id (UUID, primary key, references auth.users)
- display_name
- role: owner, admin, finance, support or viewer
- is_active
- created_at, updated_at

Only authorised PFA administrators can read this table. Role changes must be restricted to an owner-level operation and audited.

### 2. sponsor_day_requests
A request to sponsor a particular day.
- id (UUID, primary key)
- sponsorship_date (date)
- donor_name, phone, email (nullable)
- dedication_category: memorial, birthday, anniversary or general
- dedication_message (nullable)
- amount_paise (integer; do not use floating-point currency)
- currency (default INR)
- request_status: pending, confirmed, cancelled or refunded
- payment_status: unpaid, pending, paid, failed, refunded or offline_pending
- created_at, updated_at

The unique-date rule must be enforced only after PFA confirms whether each date can have one sponsor or multiple sponsors. Do not assume a one-sponsor-per-day policy without approval.

### 3. flexible_donation_requests
Flexible donation enquiries and contributions.
- id (UUID, primary key)
- donor_name, phone, email (nullable)
- amount_paise (integer), currency (default INR)
- purpose and dedication_message (nullable)
- request_status and payment_status
- created_at, updated_at

### 4. payment_transactions
Authoritative payment record linked to a sponsorship or donation.
- id (UUID, primary key)
- sponsor_day_request_id (nullable FK)
- flexible_donation_request_id (nullable FK)
- gateway, gateway_order_id, gateway_payment_id, gateway_event_id (nullable)
- amount_paise, currency
- status: created, pending, verified_paid, failed, refunded or verification_required
- payment_method: online, upi_offline, bank_transfer, cash or other
- verified_by (nullable FK to auth user), verified_at, reference_note
- created_at, updated_at

Add constraints so a transaction belongs to exactly one request type, gateway IDs are unique when present, and amounts are positive. Gateway verification must be performed server-side against the provider's signature/API.

### 5. acknowledgements
- id (UUID, primary key)
- payment_transaction_id (FK)
- acknowledgement_number (unique)
- issued_at
- channel: email, whatsapp or manual
- delivery_status
- issued_by (nullable for automated issuance)

Issue only after payment_transactions.status = verified_paid. Tax/80G wording must remain disabled until PFA confirms eligibility and approved language.

### 6. communication_consents
- id
- sponsor_day_request_id or flexible_donation_request_id
- channel: email or whatsapp
- purpose: receipt, transactional_update, reminder, annual_reminder or marketing
- consented, consented_at, withdrawn_at

Consent must be purpose-specific. No marketing messages by default.

### 7. reminders
- id
- request reference
- reminder_type: payment_followup, sponsorship_day or annual_remembrance
- scheduled_at
- status: scheduled, sent, paused, cancelled or failed
- channel, sent_at
- created_at, updated_at

Only schedule reminders where the donor has given the required consent. Annual remembrance reminders are opt-in only.

### 8. webhook_events
- id
- provider
- provider_event_id (unique per provider)
- event_type, received_at, signature_valid
- processing_status: received, processed, rejected or failed
- payload_redacted (JSONB; exclude unnecessary personal/payment secrets)
- processed_at

Use idempotency so replayed webhook events cannot create duplicate payments or acknowledgements. Verify signatures before processing.

### 9. admin_audit_log
- id
- actor_user_id
- action
- entity_type, entity_id
- before_snapshot and after_snapshot (redacted JSONB)
- created_at

Record sensitive administrative actions, especially offline payment verification, refunds, status changes, acknowledgement issuance and role changes.

## Access and Row Level Security plan
- Enable RLS on every table exposed through the Supabase API.
- Anonymous/public users may submit requests through a narrowly scoped server endpoint; they must not receive general table read access.
- Public users must never list or query donor records, payment transactions, acknowledgements, consents, reminders, webhook events or audit logs.
- PFA administrators must authenticate and have an active admin_profiles record.
- Finance users may access payment and acknowledgement functions required for reconciliation, but not manage administrator roles.
- Support users may view and update permitted enquiries but cannot mark payments paid or issue financial acknowledgements.
- Only owner/admin roles may manage administrator access.
- Payment confirmation, refund and acknowledgement operations should run through server-side functions with explicit role checks and audit logging.
- Never trust a role or payment status supplied by the browser.

## Public workflow
1. Visitor submits a sponsor-day or flexible-donation request.
2. Server validates fields, amount limits and date rules; stores request as pending.
3. Server creates a gateway order or records an offline payment as awaiting verification.
4. Gateway sends a signed webhook; server verifies signature and transaction details.
5. Server updates payment to verified-paid idempotently.
6. Server creates acknowledgement and permitted notifications.
7. Admin dashboard shows request, payment and communication history.

## Decisions requiring PFA approval before implementation
- Confirm the sponsor-a-day amount; ₹4,000 is only the previously configured amount.
- Confirm whether a date can have one sponsor or multiple sponsors.
- Confirm flexible donation minimum/maximum and permitted purposes.
- Confirm which payment gateway and merchant account PFA will use.
- Confirm whether cash, UPI and bank transfers will be accepted and who can verify them.
- Approve acknowledgement wording and whether any tax/80G receipt is legally available.
- Approve consent wording and reminder schedule.
- Confirm PFA staff roles and named administrators.

## Implementation gate
This document is a schema and security design, not executable migration SQL. Do not run migrations until the dedicated PFA Supabase project exists, the design is approved, and the RLS policies can be tested. Existing Sunfleurs projects must not be used for PFA data.