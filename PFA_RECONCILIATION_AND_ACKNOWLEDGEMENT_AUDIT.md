# PFA Little Bowl — reconciliation and acknowledgement audit

Status: review note for the isolated `razorpay-backend-prep` branch. No runtime code, production database, payment service, or public checkout was changed by this review.

## 1. Critical reconciliation finding: a second captured payment can be hidden

**Status: implementation drafted; automated validation pending.** The webhook processor compares the incoming payment ID with `payment_transactions.gateway_payment_id` while holding the payment row lock. A same-ID replay is acknowledged idempotently. A different captured payment ID is marked rejected and retained in `webhook_events.payload_redacted`; the original verified ledger ID and `verified_paid` state are preserved.

A separate `payment_reconciliation_incidents` table has now been added in `database/PFA_RECONCILIATION_INCIDENTS_DRAFT.sql`. It stores the provider event, payment transaction, order ID, original and conflicting payment IDs, amount, currency, incident type and open/resolved state. Unique constraints prevent a provider event or conflicting provider payment from creating duplicate incidents. The runtime role receives INSERT only; it cannot read or resolve incidents. The webhook processor appends the incident in the same transaction as the conflict event record. Integration tests now check incident evidence and replay deduplication.

The latest CI initially failed because a PostgreSQL bigint was compared as a string in one assertion; the assertion was corrected in commit `f44569ca01f4e77aaed02972d31dee58532f19e9`. The push and pull-request runs for that correction are still pending in this audit snapshot.

**Still required before live use:**
- Add an authenticated staff review/resolution workflow with role-scoped read access, actor/reason/timestamp capture and immutable audit evidence.
- Add operator alerting and a reliable notification/outbox path.
- Add concurrency tests for simultaneous distinct captured payment IDs and concurrent staff resolution.
- Keep second-capture accounting and any refund separate from the original verified payment; never overwrite the first payment ID or create an unsupported second ledger row.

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

1. Validate the dedicated incident register and webhook append path in CI; then add staff review/resolution, operator alerts and concurrency tests.
2. Design and implement acknowledgement issuance and delivery outbox with idempotent retries.
3. Implement restricted staff reconciliation and alerting.
4. Test all concurrency and late-event cases against disposable PostgreSQL, then Razorpay Test Mode.
5. Keep production payment activation blocked until PFA approves the operating procedure, staff roles and donor-facing acknowledgement wording.

No acknowledgement has been issued, no payment has been reconciled in production, and no live payment or database state has been touched.


## 6. Acknowledgement issuance and delivery outbox — draft added

The branch now includes `database/PFA_ACKNOWLEDGEMENT_OUTBOX_DRAFT.sql`. On the first transition of a payment ledger row to `verified_paid`, a database trigger atomically:
- generates a unique `PFA-LB-YYYY-########` acknowledgement number;
- inserts exactly one acknowledgement for the payment transaction;
- writes an immutable system audit event;
- queues one delivery item only when the latest explicit `receipt` consent for email or WhatsApp is true and the corresponding contact field exists.

Email is preferred when both channels are explicitly consented. If no eligible consent/contact pair exists, the acknowledgement is issued with manual delivery status and no electronic message is queued. The trigger and unique constraints make issuance idempotent; a later webhook replay cannot create a second acknowledgement.

CI now applies the draft migration and tests the acknowledgement number, single-row issuance, explicit-consent outbox insertion, and duplicate-update behaviour. This remains a review draft until the new CI run passes.

**Not yet implemented:** an outbound email/WhatsApp worker, provider delivery, retry scheduling/claiming, donor-safe receipt retrieval/resend, and staff UI. No message is sent by this migration. Any worker must re-check the latest consent and recipient at send time and must use an idempotent provider strategy. No donor-facing receipt wording has been approved.


## 7. Delivery worker core — added, adapter and deployment still blocked

The backend now contains `backend/src/acknowledgement-delivery.js`, a bounded worker core that:
- claims due rows using `FOR UPDATE SKIP LOCKED` so concurrent workers do not claim the same row;
- re-checks the latest receipt consent and current recipient field before sending;
- passes a stable acknowledgement/channel idempotency key to the provider adapter;
- records sent, retry-scheduled or manual-review outcomes without exposing recipient data in its result;
- uses bounded exponential retry and a ten-minute claim lease for recovery after worker interruption.

Unit tests cover successful delivery, stable idempotency-key construction, retry scheduling, and suppression of provider error text. CI syntax-checks the module and runs the unit suite.

**Not connected or authorised:** there is no email/WhatsApp provider adapter, no delivery credentials, no scheduled worker process, and no live worker database identity/permission grant. This is deliberately not called or scheduled by the HTTP payment server. No donor message has been sent. A production adapter must guarantee provider-side idempotency and be tested for the send-success/database-timeout case before enabling delivery.


Worker hardening update: delivery completion/failure state and acknowledgement delivery status now commit together. A database error after provider acceptance bubbles up instead of being misclassified as a provider delivery failure; the lease recovery path retries with the same provider idempotency key. Recipient addresses/numbers are trimmed and revalidated at claim time.


## 8. Send-time consent and worker-claim fencing — 29 December 2026

A further review found that the previous worker implementation checked consent while claiming an outbox item, but did not re-read consent immediately before calling the provider. A donor could therefore withdraw consent during the interval between claim and send.

The worker has now been hardened:
- It re-reads the latest channel-specific receipt consent and current recipient immediately before provider delivery. If consent or a usable recipient is no longer present, it suppresses the send and moves the item to manual review.
- Each claim receives a fresh database-generated `claim_token`. Success, failure and manual-review finalisation are conditional on that exact token, preventing a worker whose ten-minute lease expired from overwriting a later worker's outcome.
- The token is cleared when an item leaves the sending state or its lease expires.
- Tests now cover updated recipient use, consent/recipient withdrawal suppression, and stale-claim finalisation rejection.

Commits: `3caa677bf4abc2797b13303828f370660f5ab4fe` (worker), `34bd25ee8da3f93272dbf2639237146e5a875d84` (schema), `0b797acdc4214d2b46643bb1cf9677f73d4ed598` and `75d40c525addd451655770ebff858735949167e0` (tests).

CI for the final test commit is still running. Earlier runs against the intermediate worker/schema commits failed because the test fixture had not yet been updated for claim tokens; those failures are not being represented as passes. No provider adapter, live worker, donor delivery, database migration or production change has been enabled.


### CI validation completed — 29 December 2026

The final worker-hardening commit passed PR CI run #548: https://github.com/calvinmiranda-prog/pfa-little-bowl-card/actions/runs/52428121984. The run completed locked dependency installation, syntax checks, all disposable PostgreSQL schema and permission checks, simulated payment-flow integration, acknowledgement/outbox checks, and the complete Node test suite successfully (101 tests; 101 passed). This validates the branch's draft implementation in CI only. It does not validate a live PFA database, provider adapter, donor delivery, Render deployment, or production payment activation.
