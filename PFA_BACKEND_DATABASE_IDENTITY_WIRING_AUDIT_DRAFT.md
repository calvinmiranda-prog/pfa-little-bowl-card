# PFA Little Bowl — backend database identity wiring audit

**Status:** Source audit on `razorpay-backend-prep`. No runtime code, secrets, Render settings, database roles or migrations changed.

## Executive finding

The SQL drafts now describe multiple database security identities, but the Node backend still constructs and injects one PostgreSQL pool from one `DATABASE_URL` into the public donation, refund-request, order, checkout-verification and webhook paths. Therefore the intended separation of public API and webhook credentials is not yet operationally implemented.

This is a concrete architecture-to-runtime gap. It must be closed before claiming that the database role split is active.

## Source evidence

### One pool is created and shared

In `backend/src/server.js`:

- `environmentSchema` requires one `DATABASE_URL`.
- `buildRuntime()` creates one `new Pool({ connectionString: config.DATABASE_URL, ... })`.
- The same `pool` is passed into `createApp()`.
- The public donation writer, public refund writer, order handler, checkout verification lookup and webhook processor all receive/use that pool.
- `/ready` checks that same pool with `SELECT 1`.

The HTTP webhook route calls `webhookProcessor({ pool, ... })`, and `webhook-processor.js` constructs both captured-payment and refund webhook database adapters from that same pool. Checkout verification also uses the same pool.

### Public function-only adapter

`backend/src/database/public-payment-api.js` calls only:
- `private.pfa_create_public_donation_request(jsonb)`
- `private.pfa_request_full_refund_by_capability(text,text)`

This matches a function-only public API login, provided those SECURITY DEFINER functions are explicitly assigned to their dedicated owners and all nested trigger/function access is reviewed.

### Order functions are not yet aligned

`backend/src/order-attempts.js` and `backend/src/provider-orders.js` call:
- `private.pfa_claim_razorpay_order_attempt(text,uuid,bytea,bigint)`
- `private.pfa_attach_razorpay_order(uuid,text)`
- `private.pfa_mark_razorpay_order_reconciliation_required(uuid,text)`

The current order SQL draft declares these functions SECURITY INVOKER and grants execution to `pfa_payment_runtime`. The later owner candidate changes them to SECURITY DEFINER, assigns `pfa_order_function_owner`, and grants EXECUTE to `pfa_payment_api`. The candidate is not yet proven as the single authoritative migration path. The runtime adapter has no knowledge of which role is connected; its behavior is entirely determined by the pool credential.

### Webhook functions use the same pool today

`backend/src/webhook-processor.js` calls the captured-payment and refund webhook SQL functions through adapters created from the `pool` supplied by `server.js`.

The SQL webhook drafts currently grant execution to the CI-only `pfa_webhook_api_test`, while the public API role draft grants the same functions to `pfa_payment_api`. The webhook function-owner draft says the webhook login must be separate from `pfa_payment_runtime`.

These facts are not compatible with a single shared pool if PFA intends distinct public API and webhook LOGIN credentials.

## Required implementation decision

Before code changes, PFA must choose one of these operational patterns:

### Pattern A — one public API LOGIN for public routes and webhook RPCs

- Keep one backend pool and one Render database secret.
- The LOGIN is a member only of the canonical API group.
- Public API group receives EXECUTE only on approved public functions, including order and webhook functions.
- Every SECURITY DEFINER function family has a separate NOLOGIN owner with a complete privilege/trigger audit.
- No direct table grants to the LOGIN.
- This is simpler operationally but does not isolate the webhook endpoint from public API database credentials.

### Pattern B — separate public API and webhook LOGINs

- Keep the public API pool/credential for donation intake, refund request and order/checkout functions.
- Add a separate webhook pool/credential and a separate Render secret (for example, a precisely named webhook database URL variable).
- Pass the webhook pool only to `/api/payments/webhook`; do not let public route handlers or browser verification use it.
- Readiness must test both pools and report not-ready if either required identity is unavailable.
- Each LOGIN must have only its intended group membership and EXECUTE grants.
- Add tests proving that the public pool cannot execute webhook-only functions and the webhook pool cannot execute public intake/order functions.
- Keep both credentials out of logs and Git.

Pattern B offers stronger endpoint credential separation but adds operational configuration and health-check complexity. No choice should be silently inferred from the draft SQL.

## Additional required closure

1. Decide whether checkout verification belongs to the public API group or a separate minimal verification identity. It currently shares the same pool as webhooks.
2. Confirm the production order functions are SECURITY DEFINER owned by `pfa_order_function_owner`, or retain the invoker/runtime model consistently. Do not mix both grant models.
3. Standardise webhook function EXECUTE grantee: production group name vs `pfa_webhook_api_test`. Remove CI-only grants from the candidate production migration.
4. Make the role-owner and worker migration order explicit. The public API login must not inherit any function-owner or worker privileges.
5. Test each real Node adapter with a pool connected as its exact intended LOGIN, not only by calling SQL under a superuser or a generic SET ROLE fixture.
6. Keep Render's existing TLS validation. Any second pool must use the same validated CA and strict certificate checking; never bypass TLS.
7. Ensure the `/ready` check covers all required pools without exposing role names, hostnames, secrets or database errors to public callers.

## Safe next sequence

1. Resolve Pattern A vs Pattern B as a PFA operational decision.
2. Reconcile the SQL role/function matrix against this runtime wiring.
3. Implement pool injection and environment validation only after the identity pattern is fixed.
4. Add unit tests for pool routing and negative identity access.
5. Add disposable PostgreSQL 17 tests with distinct LOGINs and the full Node adapters.
6. Only after those tests pass, prepare a staging installation plan and seek explicit staging authorisation.

No SQL, Render configuration, Razorpay configuration, public route or live donation path was changed by this audit.
