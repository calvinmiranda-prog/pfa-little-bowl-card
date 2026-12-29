# PFA Little Bowl — refund and payment-finalisation review

Status: review note for the isolated `razorpay-backend-prep` branch. This is not an approved refund policy or an executable migration. No production database, payment service, or public checkout has been changed.

## Findings

### 1. Refund processing is not implemented

The v4 review schema permits `refunded` values in `payment_transactions.status`, `sponsor_day_requests.payment_status`, `flexible_donation_requests.payment_status`, and request status fields. However, the current branch has:

- no refund endpoint or staff-authorised refund command;
- no Razorpay refund API adapter;
- no refund record/table containing provider refund ID, amount, status, reason, actor, timestamps, and idempotency key;
- no refund webhook processor or reconciliation path;
- no transaction that atomically records provider-confirmed refund evidence and updates the payment/request summary;
- no tested partial-refund or multiple-refund accounting.

Therefore, `refunded` is only a schema state option. It must not be set manually or treated as proof that money was returned. A payment must remain `verified_paid` until provider-confirmed refund evidence is reconciled.

### 2. Refund policy is a PFA decision

Before implementation, PFA must decide whether refunds are allowed, who may authorise them, full versus partial refunds, time limits, fees, handling of duplicate payments, and the donor communication/acknowledgement process. The code must not invent these rules.

### 3. Payment failures and retries need explicit reconciliation

The current webhook processor intentionally processes `order.paid` as the authoritative success event and ignores other event types. This avoids incorrectly treating a single failed payment attempt as a terminal failure when a donor may still retry against the same Razorpay order.

The order-attempt schema includes `failed_confirmed`, but there is no complete provider-backed transition that proves an order can safely be closed and a new order created. A timeout, browser dismissal, or a `payment.failed` event alone must not release the active-attempt lock or trigger a replacement order. The provider order and all associated payments need reconciliation first.

### 4. Existing safeguards worth retaining

- The webhook verifies the exact raw-body HMAC and requires an event ID.
- Duplicate webhook event IDs are deduplicated.
- The processor matches order ID, payment ID, captured state, amount and currency.
- The payment transaction is locked before state transition.
- A terminal `failed` ledger row cannot be revived by a later `order.paid` event; this has an integration test.
- The SQL schema has unique indexes for gateway order IDs, payment IDs and event IDs.
- Acknowledgements are constrained to verified-paid payments.

## Required design before refund code

1. Obtain PFA's written refund and authorisation rules.
2. Add a dedicated refund ledger with immutable financial identity and provider evidence. Support idempotent requests and multiple partial refunds only if PFA authorises them.
3. Restrict initiation and approval to authenticated staff roles; separate requester and approver if PFA requires dual control.
4. Call the provider only after a durable refund claim is committed. On uncertain provider responses, reconcile by provider refund ID/reference; never issue a second refund automatically.
5. Verify provider-confirmed refund status before updating the payment ledger. Preserve the original payment and every refund as separate financial evidence.
6. Make full/partial refund totals impossible to exceed the captured amount, using row locks and database constraints/transactions.
7. Add signed webhook handling and reconciliation for refund events, with duplicate-event protection.
8. Update donor/request summaries and append audit evidence atomically. Do not overwrite or delete the original payment record.
9. Test duplicate submissions, concurrent refund claims, partial/full refunds, provider timeout after acceptance, duplicate/out-of-order webhooks, over-refund attempts, and staff permission boundaries against disposable PostgreSQL and Razorpay Test Mode.

## Release decision

Refund functionality is a release blocker for any claim that the payment backend supports end-to-end refunds. The present branch remains preparation-only. No refund policy has been assumed, no refund has been initiated, and no live payment or database state has been touched.
