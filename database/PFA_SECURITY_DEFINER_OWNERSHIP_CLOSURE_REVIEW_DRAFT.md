# PFA Little Bowl — SECURITY DEFINER ownership closure review

**Status: source-review findings only. Not an executable migration. No database changes authorised or applied.**

This review follows the ownership/grant audit and inspects the current SQL drafts on `razorpay-backend-prep`.

## Confirmed ownership gaps

### Public donation intake

File: `database/PFA_PUBLIC_DONATION_INTAKE_FUNCTION_DRAFT.sql`

The function `private.pfa_create_public_donation_request(jsonb)` is declared `SECURITY DEFINER`, with an empty search path, but the file does not assign it to a dedicated NOLOGIN owner. It grants execution to `pfa_payment_runtime`.

The function reads private policy, idempotency and refund-capability tables and inserts into sponsor/flexible request, communication-consent and audit tables. Its effective authority is therefore inherited from the migration executor unless ownership is explicitly transferred.

**Required correction:** define a dedicated public-intake function-owner role with only the required columns/table operations and RLS policies; explicitly transfer the function to it; grant only the final API group role EXECUTE; remove the legacy runtime grant. The precise privilege list must be derived from the complete function body and all invoked triggers.

### Refund request functions

File: `database/PFA_REFUND_REQUEST_TRANSACTION_DRAFT.sql`

Both `private.pfa_request_full_refund(uuid,text)` and `private.pfa_request_full_refund_by_capability(text,text)` are `SECURITY DEFINER`, but neither has an explicit owner transfer in this file.

The capability wrapper resolves a hashed donor capability, locks the parent request, checks for exactly one verified payment, then calls the inner payment-ID function. The inner function writes refund request/event and admin audit rows.

**Required correction:** explicitly assign the inner function to a narrowly privileged refund-request transaction owner and the capability wrapper to an owner with only capability lookup, parent/payment lookup and EXECUTE on the inner function. Do not grant the inner payment-ID function to the public API role. Remove the old `pfa_payment_runtime` wrapper grant once the final API role is selected.

### Function-owner setup must precede ownership transfer

PostgreSQL requires the new owner to have the necessary schema privileges and the migration executor to be able to transfer ownership. The current webhook, acknowledgement and refund-worker drafts each have different owner-role setup patterns. A unified migration must order role creation, schema USAGE/temporary CREATE where required, object/table/column grants, RLS policies, function creation, ownership transfer, and removal of temporary CREATE privileges. Do not solve ownership gaps by leaving functions owned by `postgres`, `service_role`, or another privileged login.

## Additional privilege review notes

- The webhook owner draft is intentionally non-PII and separate from acknowledgement access. Keep that separation; verify its full trigger call graph in PostgreSQL 17.
- The acknowledgement owner draft has explicit ownership transfers for its two SECURITY DEFINER trigger functions and revokes temporary schema CREATE. It is a stronger pattern to follow, but still needs disposable-database validation.
- Refund submission and reconciliation worker drafts explicitly transfer their worker functions to dedicated NOLOGIN owners. Preserve separate worker roles and logins; do not fold worker permissions into the public payment API.
- Order runtime functions remain SECURITY INVOKER and require their invoker role's column grants and RLS. They are not made compatible with an EXECUTE-only API merely by adding a grant to a different group role.

## Required disposable PostgreSQL tests before staging

1. Apply the full candidate migration to a clean PostgreSQL 17 database.
2. Query `pg_proc.prosecdef`, `pg_get_userbyid(proowner)`, schema ACLs, table/column ACLs, policies and role memberships for every SECURITY DEFINER function.
3. Assert no payment API or worker LOGIN owns a SECURITY DEFINER function, has BYPASSRLS, inherits a privileged role, or has direct donor/payment/refund table access.
4. `SET ROLE` to each NOLOGIN owner in controlled tests and exercise the complete trigger/function call graph, including rollback when any required privilege is missing.
5. Call each public/worker function as its intended API group role and verify unrelated functions, tables, sequences and schemas are denied.
6. Verify the final grants do not leave stale `pfa_payment_runtime`, `pfa_webhook_api_test`, PUBLIC, anon, authenticated or service_role execution paths.
7. Test idempotency, duplicate/replayed events, refund request capability scoping, consent suppression and acknowledgement issuance.

## Release boundary

No staging or production DDL, role provisioning, login credential, Render environment variable, Razorpay setting or public route was changed by this review. The dedicated PFA staging project remains the only acceptable next database target after a complete tested migration and explicit staging authorisation. The live SBI UPI route must remain untouched.
