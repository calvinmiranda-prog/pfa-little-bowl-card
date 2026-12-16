# Little Bowl Project — Migration Specification

**Destination:** PFA website section at `https://pfa.sunfleurs.com/#little-bowl`  
**Development branch:** `pfa-main-website`  
**Status:** Specification only; no live application or data has been changed.

## 1. Migration safety

- Keep the existing AppDeploy sponsorship application and shareable card online until the replacement is built, tested, approved and reconciled.
- Do not change DNS, the existing custom domain, the original repository `main` branch or the existing AppDeploy application during this development stage.
- Preserve the existing shareable card as a separate shareable experience during the transition.
- Export the existing records before migration. Reconcile record counts, amounts, dates, donor details and payment statuses with PFA before switching.
- Do not assume that the old AppDeploy backend can be copied directly. Reimplement its workflows against the dedicated PFA backend and database.

## 2. Existing user journeys to preserve

The existing project has supported these journeys. Confirm current values and wording with PFA before launch:

### Sponsor a day
- Calendar-based selection of a sponsorship date.
- A displayed day-sponsorship amount of ₹4,000 in the existing project information.
- Capture the donor's details and selected date.
- Record the purpose/dedication where supplied.
- Support categories such as memorial, birthday, anniversary and general sponsorship.
- Provide an acknowledgement and reminder workflow only after the required checks.

### Flexible donation
- Suggested amounts previously configured between ₹100 and ₹25,000, with a custom amount option.
- Capture donor name, phone and email where supplied.
- Capture purpose and dedication where relevant.
- Obtain consent for optional communications and reminders.

These amounts, categories and form fields are documented from the previous project configuration and must be rechecked against the live application before being treated as current public terms.

## 3. Existing data and backend reference

The previous AppDeploy application used these data tables:
- `sponsor_day_requests`
- `flexible_donation_requests`

Previously identified application routes:
- `/api/_healthcheck`
- `/api/calendar?month=YYYY-MM`
- `/api/requests`
- `/api/donations`
- Admin notification subscribe/unsubscribe routes
- Admin request and donation listing routes
- Admin update routes for donations and requests

These names are a migration reference, not a guarantee that the old endpoints are publicly accessible or that their schema is complete. Retrieve and verify the current source and export records through the authorised AppDeploy administration workflow before migration.

## 4. Payment and acknowledgement rules

- The new site must not treat a browser redirect, screenshot or client-side success message as proof of payment.
- Mark an online payment successful only after the backend verifies the payment gateway callback/signature and transaction details.
- Offline UPI/bank payments remain pending until an authorised PFA administrator verifies them and records the reference.
- Generate acknowledgements only after verified payment.
- Acknowledgement should include donor name, amount, payment date, transaction/reference ID, purpose, unique acknowledgement number and PFA identity.
- Do not label an acknowledgement as an 80G or tax receipt unless PFA's eligibility and approved wording are confirmed.
- Failed, pending, duplicate and refunded transactions must have distinct statuses and an audit trail.

## 5. Reminder and communication controls

- Optional WhatsApp and email acknowledgement, subject to consent and provider configuration.
- Configurable pending-payment follow-up.
- Upcoming sponsored-day reminder.
- Optional annual remembrance reminder only when explicitly selected by the donor.
- Record consent, timestamp, channel and opt-out.
- Provide administrators with controls to pause, cancel or resend permitted notifications.
- AI must never mark a payment as paid or issue a payment acknowledgement.

## 6. PFA administration requirements

The replacement administration area should support:
- Search and filter sponsorship requests and donations.
- View payment state and verification history.
- Verify offline payments with administrator identity and reference.
- Resend an acknowledgement where appropriate.
- Pause or cancel reminders.
- View communication history and delivery status.
- Export records for PFA reconciliation and accounting.
- Role-based access and an audit trail.

## 7. PFA data isolation and security

- Use a separate PFA Supabase organisation and project; do not use either existing Sunfleurs Supabase project.
- Enable and test Row Level Security on every exposed table.
- Keep service-role keys and payment secrets on the server only.
- Verify webhook signatures server-side.
- Restrict administrator functions to authorised PFA accounts.
- Do not expose donor or sponsorship records in public pages, URLs or client-side source.
- Back up and verify migrated data before cutover.

## 8. Acceptance tests before launch

- Calendar loads correct dates and prevents conflicting day sponsorships according to PFA's approved policy.
- Valid and invalid form submissions behave correctly.
- Payment success, failure, pending, duplicate and refund paths are tested with gateway test mode.
- Offline payment verification is restricted to authorised administrators.
- Acknowledgements are issued only after verified payment.
- Consent, opt-out and reminder controls work.
- Existing records are exported, imported and reconciled.
- Mobile sharing opens the actual shareable card, not just the homepage.
- PFA approves the final workflow and gives explicit cutover approval.

## 9. Current limitations

The current homepage is a static development draft. Its Little Bowl section still links to the existing AppDeploy application as a temporary bridge. No replacement Little Bowl backend, calendar, payment integration, data migration, notifications or admin dashboard has been deployed. No live service has been changed by this specification.
