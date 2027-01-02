# PFA Little Bowl — payment API database boundary audit

Status: code-review note for the `razorpay-backend-prep` branch. This is not a production approval or a database migration.

## Scope inspected

The audit reviewed the current Node payment API call paths in:

- `backend/src/server.js`
- `backend/src/order-handler.js`
- `backend/src/order-attempts.js`
- `backend/src/provider-orders.js`
- `backend/src/webhook-processor.js`
- `backend/src/public-donation-writer.js`
- `backend/src/public-refund-request-writer.js`
- the database adapters under `backend/src/database/`

## Findings

### 1. Order claim and provider-order persistence

The order handler delegates durable claim operations to `claimOrderAttempt`. That module calls the allowlisted `private.pfa_claim_razorpay_order_attempt` function through `createOrderClaimDatabaseApi`.

Provider order attachment and uncertainty-state changes are delegated to the allowlisted functions:

- `private.pfa_attach_razorpay_order`
- `private.pfa_mark_razorpay_order_reconciliation_required`

The Node orchestration performs Razorpay network calls outside database transactions and does not issue direct payment-table SQL in these paths.

### 2. Captured-payment and refund webhooks

The webhook processor validates the raw-body signature before calling the database adapters. Captured-payment and refund events are delegated to:

- `private.pfa_process_razorpay_captured_payment`
- `private.pfa_process_razorpay_refund_event`

The adapters expose fixed operations and parameterised arguments; they do not expose a generic SQL/RPC method to route handlers.

### 3. Public donation and donor refund-request intake

The public intake writers call dedicated SQL functions through narrow adapters:

- `private.pfa_create_public_donation_request`
- `private.pfa_request_full_refund_by_capability`

These operations are function-based in the inspected Node call paths. Their SQL ownership, ACLs, search paths and effective privileges still require staging verification.

### 4. Checkout verification

The checkout verification adapter calls `private.pfa_get_razorpay_checkout_verification` and returns only the limited order/amount/currency/status fields required for provider verification.

### 5. Readiness probe exception

`GET /ready` executes `SELECT 1` using the same PostgreSQL pool. This is a minimal connection/readiness probe, not table access. It does mean the payment login needs ordinary connection capability and permission to execute a trivial query; it does not require payment-table grants.

## Important limitation

This review finds that the inspected Node payment paths use named database functions for donation intake, refund request intake, order claiming, order persistence, checkout verification and webhook ledger transitions. It does **not** prove that the current SQL function ownership and grants form a complete least-privilege boundary. In particular:

- the direct-column payment runtime role draft remains in the repository and is not equivalent to the newer function-only API design;
- the production login and role membership have not been provisioned or tested;
- every referenced function must be checked for owner, SECURITY DEFINER/INVOKER mode, fixed search_path, fully qualified references, PUBLIC EXECUTE and default ACLs;
- refund and acknowledgement worker credentials must remain separate from the public payment API login;
- staging must verify the effective role after connection/pooler authentication, not just the NOLOGIN permission-group role;
- CI runs against disposable PostgreSQL and is not evidence of live Supabase or Render acceptance.

## Staging acceptance checklist

1. Provision a dedicated PFA staging project and dedicated non-owner login only after PFA approval.
2. Confirm the login's attributes and recursive membership closure; reject membership paths to privileged roles.
3. Grant only EXECUTE on the exact public payment API functions required by the Node routes, plus schema USAGE and connection capability.
4. Confirm no direct SELECT/INSERT/UPDATE/DELETE/TRUNCATE on payment tables and no donor PII access.
5. Confirm no EXECUTE on refund-worker, acknowledgement-worker, staff/admin or unrelated internal functions.
6. Inspect each callable function's owner, SECURITY DEFINER status, search_path, object references and effective ACL.
7. Verify PUBLIC and default function EXECUTE are revoked where required; inspect default table/sequence ACLs as well.
8. Confirm Data API exposed schemas do not expose private worker functions or payment base tables.
9. Verify TLS certificate validation and selected Supabase connection/pooler mode from the actual Render staging runtime.
10. Run fictional-data Razorpay Test Mode order, lookup, webhook replay, refund and failure-recovery tests; preserve sanitised evidence.

## Release boundary

No production SQL, role, credential, Supabase setting, Render service, DNS record, donor communication or payment activation is authorised by this audit. Keep the PR draft and unmerged until PFA approval and all release gates are satisfied.
