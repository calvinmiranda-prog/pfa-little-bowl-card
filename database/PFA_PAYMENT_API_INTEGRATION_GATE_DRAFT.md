# PFA Little Bowl — payment API integration gate after core CI

**Status:** implementation review; not an executable migration. No database or provider settings were changed.
**Branch:** `razorpay-backend-prep`
**Core CI:** PostgreSQL 17 run #11 and expanded privilege run #15 passed.

## Confirmed incompatibilities

### 1. Order lifecycle functions cannot be made callable by a function-only API grant alone

`PFA_RAZORPAY_ORDER_RUNTIME_FUNCTIONS_DRAFT.sql` defines the three order functions as `SECURITY INVOKER` and grants them to `pfa_payment_runtime`. Their bodies directly select/lock sponsor and donation requests, read and write `payment_order_attempts`, and insert/update `payment_transactions`.

`PFA_PAYMENT_API_FUNCTION_ONLY_ROLE_DRAFT.sql` separately grants the same signatures to `pfa_payment_api`, a NOLOGIN group role intended to have no direct table privileges. That EXECUTE grant does not confer the table privileges needed by SECURITY INVOKER code. The current API role draft therefore advertises an order path that will fail at runtime unless the caller also has underlying privileges.

**Required resolution:** redesign the order functions as carefully scoped SECURITY DEFINER functions owned by a dedicated NOLOGIN order-function owner, or retain SECURITY INVOKER and provision a separate runtime identity with the exact column privileges and RLS policies required. Do not grant broad donor/payment table access to the public API login merely to make the current functions work. The owner option must include a full trigger-call-graph audit, fixed empty search path, fully qualified references, narrow outputs, explicit ownership and negative privilege tests.

### 2. Public intake/refund grants are not aligned

The public donation intake draft and refund capability wrapper grant EXECUTE to `pfa_payment_runtime`; the function-only role draft grants the corresponding functions to `pfa_payment_api`. The API draft does not revoke the old runtime grants. A final migration must choose one production caller identity, remove stale/test grants and verify the owner roles can reach only the necessary tables and nested functions.

### 3. Webhook function identity remains inconsistent

The webhook owner draft deliberately creates a NOLOGIN owner and does not grant EXECUTE to a production API identity. The webhook function drafts use that owner; a separate API-role draft grants captured-payment and refund webhook RPCs to `pfa_payment_api`. This must be consolidated into one production identity and explicit exact-signature grants. The test-only role grants must be revoked. Checkout verification should remain a narrow read-only response and must never mark a payment paid; only a signature-verified provider event can do that.

### 4. SECURITY DEFINER ownership must be explicit for every family

The public intake and refund transaction functions are SECURITY DEFINER but their drafts do not pin ownership. The final package needs distinct least-privilege NOLOGIN owners for public intake, order lifecycle, webhook processing and refund capability/transaction work, unless a documented call-graph analysis proves two families can safely share an owner. Every owner requires explicit column-level grants, required RLS policies, no LOGIN, no elevated role attributes, fixed empty search path, and tested nested trigger/function execution.

## Canonical integration order

1. Core v4 schema and its PostgreSQL 17 CI tests.
2. Order-attempt/idempotency and refund-ledger table foundations.
3. Dedicated function-owner roles and exact grants/policies.
4. Public-intake and donor refund capability functions, with explicit owner assignments.
5. Order lifecycle functions, using the selected SECURITY DEFINER or invoker design consistently.
6. Captured-payment and refund webhook functions, with the webhook owner and one production webhook caller.
7. Refund submission and reconciliation worker functions, with separate worker identities.
8. Acknowledgement outbox, owner and delivery worker.
9. End-to-end disposable PostgreSQL 17 tests, including positive and negative `SET ROLE` tests, trigger chains, duplicate/replayed webhook events, concurrent idempotency, refund transitions and rollback behavior.
10. Only after PFA policy/retention/consent approval and all staging gates: deploy the reviewed migration to the dedicated staging project, never production as a test.

## Explicitly not done

- No broad table grants were added to `pfa_payment_api` or `pfa_payment_runtime`.
- No SQL was applied to PFA staging or production.
- No Razorpay settings, Render environment variables, donor data or public donation routes were changed.
- This review is not evidence that Razorpay payment, refund or acknowledgement flows are operational.
