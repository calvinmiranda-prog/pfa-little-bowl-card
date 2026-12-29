# PFA Little Bowl — refund and payment-finalisation review

Status: updated review note for the isolated `razorpay-backend-prep` branch, 29 December 2026. This is not an approved executable migration. No production database, payment service, or public checkout has been changed.

## PFA refund instruction received — 29 December 2026

The project lead reports PFA's instruction as: **anyone who asks for a refund must be repaid, without being asked for a reason**.

Implementation consequences:
- A donor refund request must not require a reason or justification. A reason field, if retained for internal incident notes, must be optional and must not block the request.
- The system must record the donor's request and the amount requested, link it to the original captured payment, and preserve an auditable status history.
- Repeated submissions for the same payment must be idempotent. Concurrent requests must not create duplicate provider refunds.
- A provider timeout or lost response is an uncertain outcome, not proof of failure. Reconcile the existing provider refund before any retry; never automatically issue a second refund.
- The original captured payment remains immutable financial evidence. A refund is a separate ledger event and must not overwrite or delete the original payment.
- For Razorpay payments, the refund is not complete until Razorpay confirms it and the confirmation is reconciled into the ledger.
- For donations made through the existing SBI UPI route or other offline/manual routes, a Razorpay API cannot return the funds. Those requests need a separately recorded manual refund workflow and evidence of the actual transfer.

This instruction does not itself establish the gateway's operational timing, refund fees, partial-refund rules, or an automatic refund mechanism for offline payments. Do not invent those details. The implementation should default to a full refund of the remaining captured balance for a donor's ordinary refund request unless PFA clarifies otherwise; do not expose partial-refund choices to donors or staff until that policy is explicit.

## PFA privacy and communications approvals — exact wording confirmed

The project lead has now supplied the exact three questions sent to PFA and confirmed that the first two answers were “Yes”:

1. **Donor privacy:** donor personal information may be collected and used only for processing donations, maintaining donation records and necessary administrative purposes, and must not be used for unsolicited marketing.
2. **Donor communications:** WhatsApp, SMS and email communications are entirely optional. Obtain the donor's explicit consent separately wherever applicable.
3. **Refunds:** anyone requesting a refund must be repaid without being asked for a reason.

Implementation consequences:
- Donation must remain possible when the donor declines all optional WhatsApp, SMS and email communications.
- Record consent separately by channel and purpose; no bundled or preselected marketing consent. A withdrawn consent must prevent future non-essential messages.
- The privacy notice must state the approved purposes and no-unsolicited-marketing rule clearly.
- These answers do not specify a retention duration, statutory recordkeeping period, lawful disclosure requirements, or a complete privacy notice. Do not invent a retention schedule; finalise it separately before enabling intake.
- Necessary transactional messages (for example, a payment receipt) must be distinguished from optional promotional or follow-up communications, and the exact legal/operational basis for each channel must be documented.

## 1. Current implementation gap

The v4 review schema permits `refunded` values in payment/request status fields. However, the current branch has:
- no donor refund-request endpoint or staff refund-processing command;
- no Razorpay refund API adapter;
- no refund ledger containing provider refund ID, amount, currency, status, idempotency identity, timestamps and audit actor;
- no refund webhook processor or provider reconciliation path;
- no transaction that records provider-confirmed refund evidence and updates payment/request summaries atomically;
- no tested full/partial/multiple-refund accounting.

Therefore, `refunded` is only a schema state option. It must not be set manually or treated as proof that money was returned. A payment must remain captured/verified-paid until provider-confirmed refund evidence is reconciled. A refund request being received is not the same as a refund being completed.

## 2. Required refund ledger and state model

Add a dedicated refund ledger linked by foreign key to the original verified payment transaction. Preserve, at minimum:
- immutable refund request ID and original payment transaction ID;
- request idempotency key (stored safely, e.g. as a digest) and unique provider refund ID when available;
- amount in integer paise and currency copied from the captured payment;
- request source (donor, authorised staff, or manual/offline process) and request timestamp;
- processing state with append-only state/audit history;
- provider name, provider refund ID, provider status/reference and verified timestamps for gateway refunds;
- actor identity for staff actions and evidence/reference for manual refunds;
- optional internal notes, never a mandatory donor reason.

Use row locks and database-enforced uniqueness/amount bounds. The sum of confirmed refunds must never exceed the captured amount. Repeated donor requests for an already fully refunded payment should return the existing outcome, not create another refund. If a payment has a pending or uncertain refund, block a second provider submission until reconciliation resolves it.

Suggested states: `requested`, `claimed`, `provider_pending`, `reconciliation_required`, `succeeded`, `failed_confirmed`, `manual_review`, and `cancelled`. State changes must be auditable; do not treat browser state or a donor's return-page redirect as provider evidence.

## 3. Safe processing sequence

1. Accept a donor request without demanding a reason. Verify the payment identity using a secure donor-safe reference or authenticated staff lookup; do not expose payment or donor records through public enumeration.
2. In a database transaction, lock the original payment and create or return the idempotent refund request. Check captured amount, already-confirmed refunds, and any pending/uncertain refund.
3. Commit the durable claim before contacting Razorpay. Never hold a database transaction open during the provider network call.
4. Submit the refund using a stable provider idempotency identity where supported, and persist the provider refund ID/reference.
5. If the provider response is uncertain, mark reconciliation required and query/reconcile the existing refund. Do not issue a fresh refund just because the HTTP request timed out.
6. Verify final provider status by signed webhook and/or provider-side fetch. Deduplicate events and tolerate duplicate/out-of-order delivery.
7. In one database transaction, record provider-confirmed refund evidence, update derived payment/request summaries, and append audit evidence.
8. Notify the donor only after the relevant state is known. Do not claim success while the refund is merely requested or pending.

For offline/manual payments, create a linked manual refund case. A designated PFA operator must record the actual transfer reference and evidence; a staff status change alone is not proof of repayment. Do not route an SBI UPI donation through the Razorpay refund API.

## 4. Payment failures and retries

The current webhook processor intentionally processes `order.paid` as the authoritative success event and ignores other event types. This avoids incorrectly treating a single failed payment attempt as a terminal failure when a donor may still retry against the same Razorpay order.

A timeout, browser dismissal, or a `payment.failed` event alone must not release the active-attempt lock or trigger a replacement order. The provider order and all associated payments need reconciliation first.

## 5. Existing safeguards to retain

- Exact raw-body HMAC verification and mandatory event IDs.
- Duplicate webhook event deduplication.
- Matching of order ID, payment ID, captured state, amount and currency.
- Consistent payment/request lock ordering.
- A terminal `failed` ledger row cannot be revived by a later `order.paid` event.
- Unique indexes for gateway order IDs, payment IDs and event IDs.
- Acknowledgements constrained to verified-paid payments.
- No public checkout activation while the backend origin and approved active policy are absent.

## 6. Tests required before release

Add disposable-PostgreSQL integration tests for:
- donor refund request with no reason and no contact details where policy permits;
- repeat submission with the same idempotency key;
- duplicate and concurrent requests against one payment;
- full refund and, only if policy is approved, partial refunds;
- over-refund prevention across multiple requests;
- provider acceptance followed by client timeout;
- provider refund lookup/recovery without duplicate submission;
- duplicate and out-of-order refund webhooks;
- invalid signature and provider amount/currency/reference mismatch;
- manual/offline refund evidence and separation from Razorpay;
- staff role boundaries, append-only audit history and no direct donor-ledger access;
- acknowledgement/receipt state consistency after a confirmed refund.

Then run Razorpay Test Mode cases with fictional data, including timeout-after-acceptance and webhook replay. CI against disposable PostgreSQL alone is not evidence of live provider behavior.

## 7. Release decision

The PFA instruction removes the policy blocker that previously prevented designing donor-requested refunds. It does not mean refund code exists or that the payment system is ready. Refund implementation, provider validation, offline/manual handling, and the exact retention schedule plus final donor-facing privacy/consent wording remain release gates. The approved privacy-purpose restriction and optional channel-specific communications consent must be reflected in the active policy snapshot and verified by tests.

This branch remains preparation-only. No refund has been initiated; no production migration, Render deployment, public checkout activation, PR merge, or SBI UPI change has been performed.
