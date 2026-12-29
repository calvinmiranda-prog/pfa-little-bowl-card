# PFA Little Bowl — reconciliation and acknowledgement audit

Status: review note for the isolated `razorpay-backend-prep` branch. No runtime code, production database, payment service, or public checkout was changed by this review.

## 1. Critical reconciliation finding: a second captured payment can be hidden

In `backend/src/webhook-processor.js`, when the payment transaction is already `verified_paid`, the handler marks a newly received `order.paid` event as processed and returns “Payment already verified”. It does not compare the incoming Razorpay payment ID with the existing `payment_transactions.gateway_payment_id`.

This is safe only for a replay referring to the same captured payment. If a different captured payment ID is reported for the same order, it must not be silently treated as a duplicate. It may represent a second charge or an inconsistent provider event and needs a separate reconciliation incident.

**Required correction before live use:**
- Compare the incoming payment ID to the ledger's existing `gateway_payment_id` while holding the payment row lock.
- Same payment ID: treat as a duplicate/late event, preserve the original financial evidence and acknowledge idempotently.
- Different payment ID: record the signed event as rejected or needing manual reconciliation, retain the conflicting provider identifiers and amount in a restricted incident/audit record, and alert an authorised operator.
- Never overwrite the first verified payment ID or mark a second payment as already reconciled.
- Add PostgreSQL integration tests for same-payment replay, different-payment capture against an already-paid order, concurrent distinct events, and repeat delivery of the conflicting event.

The existing `payment_transactions` row stores only one gateway payment ID. A reviewed incident/evidence design is required so a second captured payment can be recorded without overwriting the original payment. Do not improvise a second ledger row that violates the current one-attempt/one-payment assumptions.

## 2. Acknowledgements are constrained but not operationally implemented

The v4 review schema has an acknowledgement table with a unique `payment_transaction_id` and a trigger that permits insertion only when the linked payment is `verified_paid`. These are useful database safeguards.

However, the current backend does not implement:
- a server-side acknowledgement issuance workflow;
- deterministic acknowledgement-number generation and collision handling;
- atomic insert plus audit evidence;
- delivery queue/outbox and retry tracking;
- donor-safe receipt retrieval or resend;
- reconciliation for a delivery timeout after an acknowledgement was issued.

The unique payment reference prevents a second acknowledgement row for the same payment, but it does not by itself make email/WhatsApp delivery exactly-once. Delivery needs an outbox/attempt record and idempotent worker behaviour. The acknowledgement should be issued once after verified payment, and delivery may be retried without creating a second acknowledgement.

## 3. Late and out-of-order events

The existing webhook implementation:
- verifies the exact raw body signature;
- deduplicates provider event IDs;
- locks the payment transaction before applying a success transition;
- validates order ID, payment ID, captured state, amount and currency;
- rejects a transition from terminal `failed` to `verified_paid`;
- updates the order attempt to completed in the same database transaction.

The processor currently handles `order.paid` as the authoritative success event and ignores other event types. This is preferable to treating a single failed attempt or a browser dismissal as proof that the whole order cannot later be paid.

Additional tests should cover:
- same order with two different payment IDs;
- a late `order.paid` after an earlier non-success event;
- event replay during concurrent processing;
- an event arriving while provider-order attachment is being persisted;
- duplicate or conflicting captures and manual escalation.

## 4. Reconciliation operations are not yet available to staff

The code safely blocks automatic replacement orders when provider creation is uncertain, and receipt-based lookup is implemented. However, a restricted, authenticated staff workflow is still needed to inspect unresolved attempts and record a reviewed outcome.

It must show the provider receipt, order/payment identifiers, amount/currency, request reference, event history and reconciliation state without exposing unnecessary donor data. Operator actions need role checks, reason capture, immutable audit records and protection against two staff members resolving the same incident concurrently.

## 5. Release gates

1. Fix and test the different-payment-ID-after-paid edge case, with durable evidence for the conflicting capture.
2. Design and implement acknowledgement issuance and delivery outbox with idempotent retries.
3. Implement restricted staff reconciliation and alerting.
4. Test all concurrency and late-event cases against disposable PostgreSQL, then Razorpay Test Mode.
5. Keep production payment activation blocked until PFA approves the operating procedure, staff roles and donor-facing acknowledgement wording.

No acknowledgement has been issued, no payment has been reconciled in production, and no live payment or database state has been touched.
