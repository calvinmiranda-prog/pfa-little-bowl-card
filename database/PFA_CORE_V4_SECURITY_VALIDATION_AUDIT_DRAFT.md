# PFA Little Bowl — core v4 security and validation audit

**Status: review findings only. No SQL executed. No staging or production changes.**

Reviewed file: `database/PFA_DATABASE_MIGRATION_CORRECTED_REVIEW_v4.sql` on `razorpay-backend-prep`.

## 1. The file's validation claims contradict its own header

The opening comment says the v4 draft was “validated in disposable PostgreSQL 17 CI”. A later comment in the same file says:

> “STATIC REVIEW ONLY: no database connection, SQL parser, migration or RLS tests were run while preparing this file. Treat all TODOs as release blockers.”

These statements cannot both describe the same version of the file. Until a workflow run and its logs are tied to the exact v4 commit and show a successful clean PostgreSQL 17 migration plus tests, the file must be treated as **not validated**. A passing Node-only test suite or a test of a different SQL fixture would not prove this migration.

## 2. Core role-predicate SECURITY DEFINER functions have no explicit owner

The v4 file defines:

- `private.pfa_current_role()` — SECURITY DEFINER
- `private.pfa_has_any_role(text[])` — SECURITY DEFINER

Both have an empty search path and limited EXECUTE grants to authenticated users, which are useful controls. However, neither function has an explicit `ALTER FUNCTION ... OWNER TO ...` statement.

The functions read `public.admin_profiles` under RLS. Their effective database authority therefore depends on the migration executor's ownership/privileges. The current draft does not establish a dedicated NOLOGIN owner for these predicates or explicitly constrain its access to the admin-profile columns required by the functions.

**Required correction:** create a dedicated NOLOGIN role for the role-predicate functions; grant it only schema USAGE and the exact SELECT columns required on `admin_profiles`; define the corresponding RLS policy; explicitly transfer both functions to that owner; and verify the owner is not a member of a privileged role. Keep EXECUTE limited to authenticated users as intended.

## 3. Trigger-function owners also need a complete inventory

The core v4 migration defines trigger functions for payment/request integrity, verified-payment acknowledgement checks, payment status transitions, request summary synchronisation, offline verification and immutable records. Most are invoker-rights functions, not SECURITY DEFINER.

That is not automatically a defect. It means their access is the effective trigger caller's access and must be checked in the context of every later SECURITY DEFINER function and every restricted owner role. In particular, later webhook and acknowledgement drafts rely on trigger chains that update request summaries and issue acknowledgements.

**Required correction:** produce a complete trigger-to-function-to-table privilege matrix and exercise each trigger chain under the exact intended NOLOGIN function owner. A trigger firing successfully as `postgres` does not prove it will work under the restricted owner.

## 4. Core migration is not a complete payment schema by itself

The v4 core establishes initial request/payment/webhook/acknowledgement/consent/reminder/audit objects and integrity triggers. Later drafts add order-attempt tables, policy evidence, donor refund capabilities, refund ledger and worker reconciliation fields. The core file cannot be treated as the complete ordered migration without these dependent phases.

The later migrations also need to reconcile function owners and grants as one package. Applying the v4 file first and then independently applying the current drafts would preserve the known role conflicts.

## 5. Required evidence before changing the validation label

For the exact candidate commit, CI should:

1. Start a clean PostgreSQL 17 instance with the same relevant extensions and auth-role fixtures.
2. Apply the complete ordered migration from empty state with `ON_ERROR_STOP`.
3. Run catalogue assertions for every SECURITY DEFINER function: owner, search path, schema ACL, EXECUTE ACL and owner role membership.
4. Run positive and negative privilege tests under each intended API/worker group role and each NOLOGIN function owner.
5. Exercise the complete payment, webhook, refund and acknowledgement trigger chains under their restricted roles.
6. Run duplicate/replay, idempotency, rollback, refund-unknown-outcome and consent-suppression tests.
7. Publish the exact commit SHA, workflow run, job logs and test summary.

Until this evidence exists, the core v4 migration remains a review draft and the “validated in disposable PostgreSQL 17 CI” wording should be removed or corrected.

## Release boundary

No staging or production DDL, roles, logins, Render environment variables, Razorpay settings or public routes were changed by this review. The existing SBI UPI route remains outside this work.
