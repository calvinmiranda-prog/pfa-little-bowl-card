# PFA Little Bowl — staging SQL installation order

**Status: review/runbook draft. Not an authorization to install or activate payments.**

This order mirrors the PostgreSQL 17 integration sequence in
`.github/workflows/pfa-payment-backend-ci.yml`. It is an ordered set of
separate SQL files, not a combined SQL script.

## Installation rules

1. Confirm the target is the dedicated PFA payment-staging project, never the
   production project.
2. Take and verify a recoverable staging backup/snapshot before the first DDL.
3. Confirm the intended database owner and restricted runtime login/role
   memberships out of band. The API must not connect as the Supabase
   `postgres` superuser.
4. Apply each file below as a separate migration, in the listed order. Stop on
   the first error; do not skip a failed file or continue with later files.
5. Preserve every file exactly as committed, including its own transaction
   statements. In particular,
   `PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql` contains two transaction
   blocks; do not strip, merge, or rewrite those boundaries.
6. After installation, run the matching role/permission and runtime evidence
   checks. Record migration names, timestamps, outcomes, and the tested commit.
7. Do not enable public intake, deploy the backend, configure live credentials,
   or activate payments solely because this SQL sequence succeeds.

## Ordered SQL files

1. `database/PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql`
2. `database/PFA_RAZORPAY_ORDER_IDEMPOTENCY_DRAFT.sql`
3. `database/PFA_PAYMENT_RUNTIME_ROLE_DRAFT.sql`
4. `database/PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql`
5. `database/PFA_PUBLIC_DONATION_INTAKE_FUNCTION_DRAFT.sql`
6. `database/PFA_RECONCILIATION_INCIDENTS_DRAFT.sql`
7. `database/PFA_RECONCILIATION_STAFF_WORKFLOW_DRAFT.sql`
8. `database/PFA_ACKNOWLEDGEMENT_OUTBOX_DRAFT.sql`
9. `database/PFA_REFUND_LEDGER_FOUNDATION_REVIEW_DRAFT.sql`
10. `database/PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql`
11. `database/PFA_REFUND_RUNTIME_PERMISSIONS_DRAFT.sql`
12. `database/PFA_REFUND_SUBMISSION_CLAIM_DRAFT.sql`
13. `database/PFA_REFUND_SUBMISSION_WORKER_FUNCTIONS_DRAFT.sql`
14. `database/PFA_REFUND_RECONCILIATION_WORKER_FUNCTIONS_DRAFT.sql`
15. `database/PFA_WEBHOOK_FUNCTION_OWNER_ROLE_DRAFT.sql`
16. `database/PFA_ACKNOWLEDGEMENT_FUNCTION_OWNER_ROLE_DRAFT.sql`
17. `database/PFA_ACKNOWLEDGEMENT_DELIVERY_WORKER_FUNCTIONS_DRAFT.sql`
18. `database/PFA_RAZORPAY_CAPTURED_WEBHOOK_FUNCTION_DRAFT.sql`
19. `database/PFA_CHECKOUT_VERIFICATION_FUNCTION_OWNER_DRAFT.sql`
20. `database/PFA_RAZORPAY_REFUND_WEBHOOK_FUNCTION_DRAFT.sql`
21. `database/PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql`
22. `database/PFA_WEBHOOK_API_FUNCTION_ONLY_ROLE_DRAFT.sql`
23. `database/PFA_PUBLIC_INTAKE_REFUND_FUNCTION_OWNERS_DRAFT.sql`
24. `database/PFA_ORDER_FUNCTION_OWNER_ROLE_CANDIDATE_DRAFT.sql`

## Read-only evidence query

After the ordered DDL, run
`database/PFA_STAGING_ROLE_EVIDENCE_READ_ONLY.sql` and retain its output.
It is an evidence query, not a migration.

## CI-only SQL

The following are test assertions/smoke scripts used by the disposable
PostgreSQL workflow. They are not staging migrations and must not be applied
as schema changes:

- `database/ci/pfa-order-owner-assertions.sql`
- `database/ci/pfa-order-owner-runtime-smoke.sql`

Other files under `backend/test/` are likewise test fixtures or assertions,
not production/staging migrations.

## Release gates not satisfied by this runbook

A green disposable-PostgreSQL CI run does not prove a live Supabase migration,
a valid restricted LOGIN principal, Render connectivity, Razorpay Test Mode
behaviour, provider webhook delivery, refund completion, acknowledgement
delivery, or approval of final donor-facing privacy/consent wording. Those
must be independently evidenced before any public payment activation.
