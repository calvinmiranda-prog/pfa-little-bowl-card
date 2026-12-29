# PFA public donation-request workflow — implementation gate

Status: implemented as a fail-closed draft in the isolated backend branch; not approved for production or deployed.

This note is grounded in the review-only v4 database migration and the current Razorpay order handler. It does not change the database, public page, or payment configuration.

## What the current schema requires

The review-only v4 schema defines two public request records:

### Sponsor-a-day request
- `sponsorship_date` — required date
- `donor_name` — required
- `phone` — optional
- `email` — optional
- `dedication_category` — required enum: `memorial`, `birthday`, `anniversary`, `general`
- `dedication_message` — optional
- `amount_paise` — required positive integer
- `currency` — INR only

The SQL explicitly says not to impose one-sponsor-per-date or a capacity cap until PFA decides.

### Flexible donation request
- `donor_name` — required
- `phone` — optional
- `email` — optional
- `amount_paise` — required positive integer
- `currency` — INR only
- `purpose` — optional
- `dedication_message` — optional

The current order-claim code reads amount and currency from the saved request; it does not accept an amount from the browser. Keep that trust boundary.

## Implemented public API contract (isolated branch)

1. `GET /api/donations/policy` returns only the complete active approved policy; absent or invalid policy fails closed.
2. `POST /api/donations/requests` accepts `requestType` (`sponsor_day` or `flexible_donation`) plus allowed request fields. Amount and currency are not accepted from the browser for Sponsor-a-Day; the fixed amount is sourced from the active policy.
3. The route requires a UUID `Idempotency-Key`. The atomic SQL writer stores a payload digest and original request UUID; same-payload retries replay the original UUID, changed-payload reuse is rejected, and concurrent same-key requests are serialized.
4. The browser calls `POST /api/payments/orders` with the returned request type and UUID plus a separate fresh order `Idempotency-Key`.
4. Checkout confirmation is informational only; the signed Razorpay webhook remains authoritative for marking the ledger paid.
5. Public status lookups must use a separate high-entropy, non-enumerable reference or another approved mechanism. Do not expose request rows by sequential IDs or donor email/phone.

## Safeguards still required before deployment

- Server-side validation, strict request schemas, body-size limits, rate limiting, abuse controls and generic error messages.
- No public SELECT endpoint for donor records.
- No client-supplied payment amount or currency.
- Do not send email/WhatsApp merely because contact information was supplied. The schema has a separate immutable communication-consent ledger; each channel and purpose needs explicit, recorded consent and a policy version before optional messaging.
- Do not collect more donor information than the approved purpose requires.
- Avoid logging donor names, phone numbers, email addresses, dedication text, payment credentials or raw webhook payloads.
- Database writes must use the separately reviewed restricted runtime role, not Supabase `service_role` or `postgres`.
- The v4 SQL and intake function are still review copies; no schema migration or role grants have been run in the PFA project.
- Public status-reference lookup and a donor-safe status/receipt workflow are not implemented.
- The newest same-key concurrent donation-intake regression test is awaiting CI.

## Decisions PFA must confirm

1. Is ₹4,000 the fixed Sponsor-a-Day contribution, or only a suggested amount? If flexible contributions are allowed, what minimum/maximum and increments apply?
2. Should sponsor-day requests accept any date, and should multiple sponsors be allowed for one date? The SQL intentionally leaves capacity/uniqueness undecided.
3. Which contact field is required, if any: phone, email, or neither? The schema currently makes both optional.
4. What is the approved privacy notice/policy version and retention period for donor contact details and dedication messages?
5. Which communication purposes/channels are needed (receipt, transactional update, reminder, marketing), and what explicit consent text should be displayed for each? A receipt/transactional message must not be silently bundled with marketing consent.
6. Are flexible donations in scope for the first release, or should the first checkout support Sponsor-a-Day only?

## Release gate

No production endpoint, DB migration, checkout UI switch, live credentials, deployment, DNS change, or PR merge is authorized by this design note. Build only after the PFA decisions above are recorded; then test with fictional data in disposable PostgreSQL and Razorpay Test Mode.
