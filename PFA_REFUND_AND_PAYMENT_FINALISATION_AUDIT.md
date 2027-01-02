# PFA Little Bowl — refund and payment-finalisation review

Status: implementation review for the isolated `razorpay-backend-prep` branch, updated 31 December 2026. This is not an approved executable migration. No production database, payment service, public checkout, or SBI UPI route has been changed.

## PFA-confirmed policy

PFA's instruction, as relayed by the project lead: anyone who asks for a refund must be refunded without being asked for a reason.

The donor refund request must not require a reason. The current implementation models a full refund of the remaining captured balance; partial-refund choices are not exposed. Razorpay refunds require provider evidence and reconciliation. Offline SBI UPI/bank/cash refunds require a separate manual workflow and evidence of the actual transfer.

PFA also confirmed:
1. Donor information may be used only for donation processing, records and necessary administration; no unsolicited marketing.
2. WhatsApp, SMS and email communications are optional and require separate explicit consent where applicable.
3. Anyone requesting a refund is refunded without being asked for a reason.

These answers do not define retention periods, statutory recordkeeping, refund timing, provider fees or a complete privacy notice. Do not invent those details. Donation intake must remain disabled until the active policy and required privacy/consent wording are approved and configured.

## 1. Implemented refund components in this branch

The earlier version of this audit incorrectly stated that no donor refund endpoint, refund ledger, webhook processor or reconciliation path existed. That statement is stale. The branch now contains:

- Public donor refund-request route in `backend/src/server.js`, delegated to `public-refund-request-writer.js`, protected by origin checks, rate limiting, a refund capability and idempotency key.
- Refund ledger and append-only event foundation in `database/PFA_REFUND_LEDGER_FOUNDATION_REVIEW_DRAFT.sql`.
- Transactional refund-request and capability functions in the ordered SQL draft set.
- Razorpay refund provider support and refund submission worker core.
- Refund reconciliation worker core, including provider lookup, fenced claims and deferral of unresolved outcomes.
- Signed Razorpay refund webhook processing through a restricted database function API.
- A sequential polling runner in `backend/src/refund-worker-runner.js`.
- A separate worker entry point in `backend/src/refund-worker.js`.

These are code and migration drafts on the preparation branch, not a deployed operational refund service. SQL remains review-draft-only and has not been applied to Supabase. The refund worker is not running in Render or elsewhere. No refund has been initiated.

## 2. Operational gaps and release conditions

- The donor request can be recorded by the application when the required database functions are installed and the service is configured. This does not mean the refund has been submitted or completed.
- The worker core can submit and reconcile Razorpay refunds, but it is not deployed or running. Its database identities and EXECUTE-only permissions have not been provisioned or verified in staging.
- Provider outcomes must be confirmed by signed webhook and/or provider-side reconciliation. A timeout or lost response is uncertain; it must never trigger an automatic second refund with a new idempotency identity.
- Offline/manual refunds still require a designated PFA operator, a controlled workflow, and evidence of the actual transfer. Razorpay cannot return an SBI UPI transfer.
- Staff reconciliation, incident review, operator alerts and escalation procedures must be finalised and tested.
- The acknowledgement outbox worker is separate. It has no configured email/WhatsApp delivery adapter or running service. Do not claim electronic acknowledgements are operational.
- Final retention schedule, donor-facing privacy notice, consent language and communication basis remain release gates.

## 3. Financial and security invariants

- Preserve the original captured payment as immutable financial evidence; record refunds as separate ledger events.
- Derive refund amount and currency from the captured payment, not browser input.
- Prevent duplicate and concurrent refund submissions; enforce uniqueness and prevent total confirmed refunds exceeding the captured amount.
- Do not mark a refund successful based only on a donor request, browser redirect, staff assertion or unverified provider response.
- A provider timeout or unknown result must be reconciled before any further submission.
- Verify exact raw-body webhook HMAC, mandatory event IDs, event deduplication, provider refund/payment mapping, amount, currency and allowed state transitions.
- Keep database access function-only for runtime identities; no direct donor-ledger table grants.
- Maintain consistent lock ordering and append-only event/audit evidence.
- Do not route offline SBI UPI donations through Razorpay's refund API.

## 4. Validation performed and not performed

The branch's disposable PostgreSQL CI workflows have exercised refund request, submission claim, reconciliation, webhook and permission-boundary paths. The latest code commit before this audit refresh passed the payment backend CI and the core/order-owner PostgreSQL 17 PR workflows.

Those tests are not a live Razorpay test and are not evidence that the Supabase staging database, Render runtime, provider credentials, worker identities or external delivery adapters are operational.

The previous Razorpay Test Mode smoke attempt returned HTTP 401; no order was created and no payment was captured. Matching Test Mode credentials still need to be verified securely in the appropriate dashboard/workflow secrets.

## 5. Release decision

This branch remains preparation-only. The PR is unmerged. Supabase staging has no PFA application schema installed. Render is not running the latest branch and the refund worker is not deployed. Public donation intake and payments remain disabled.

Before any staging activation:
1. Create and verify a recoverable staging backup.
2. Review and apply the ordered SQL drafts to staging only.
3. Provision and verify restricted runtime and worker identities, including no direct table access.
4. Deploy the latest backend and refund worker to staging with strict TLS and database readiness checks.
5. Verify Razorpay Test Mode credentials and run controlled provider tests, including webhook replay and timeout/reconciliation.
6. Complete offline refund operations, staff reconciliation and acknowledgement delivery adapters.
7. Approve and configure the privacy, retention and consent policy.

No production migration, Render deployment, public checkout activation, PR merge, refund, donor message or SBI UPI change has been performed.
