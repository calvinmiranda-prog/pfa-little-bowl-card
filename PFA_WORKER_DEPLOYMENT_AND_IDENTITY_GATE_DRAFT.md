# PFA Little Bowl — worker deployment and identity gate

**Status: preparation / review only. Not an approval to deploy, apply SQL, create credentials, or start a worker.**

This document records the implementation-to-database identity checks required before either background worker can be enabled.

## Current code

- `npm run refund-worker` starts the existing refund worker entry point.
- `npm run acknowledgement-worker` starts the new acknowledgement worker entry point.
- Both use a dedicated PostgreSQL pool in their process, TLS certificate validation, small pool limits, and graceful shutdown.
- The acknowledgement worker requires `PFA_ACKNOWLEDGEMENT_PROVIDER_MODULE` to identify a separately reviewed module exporting `deliverAcknowledgement`. No delivery channel or provider is selected here.
- Neither worker is configured as a Render Background Worker. No worker service has been created or started.

## Critical database identity gaps

### Refund worker

The SQL drafts intentionally split the function-only identities:

| Capability | SQL API role | Functions |
|---|---|---|
| Refund submission | `pfa_refund_worker_api` | `pfa_claim_refund_submission`, `pfa_record_refund_submission_outcome` |
| Refund reconciliation | `pfa_refund_reconcile_worker_api` | `pfa_claim_refunds_for_reconciliation`, `pfa_record_refund_reconciliation`, `pfa_defer_refund_reconciliation` |

Both API roles are NOLOGIN group roles. The current `refund-worker.js` creates **one** pool from `DATABASE_URL` and uses it for both capabilities. The reviewed drafts do not define a dedicated LOGIN identity or a verified membership arrangement that safely permits that one connection to execute both function sets.

**Therefore the current refund worker must not be deployed with the general payment runtime credential.** Before deployment, either:
1. refactor the process to use two pools with separate LOGIN credentials, one restricted to each worker API group; or
2. explicitly review and test a single worker LOGIN's membership in both API groups, including proving it has no direct table privileges and no unrelated function grants.

Option 1 preserves stronger credential separation and is the safer target.

### Acknowledgement worker

The acknowledgement delivery SQL draft defines:
- NOLOGIN function owner: `pfa_ack_delivery_function_owner`
- NOLOGIN execute-only API group: `pfa_ack_delivery_worker_api`

The worker entry point accepts a separate `DATABASE_URL`, but no dedicated LOGIN identity or Render secret has been provisioned or verified. Its connection must be a dedicated LOGIN that can execute only:
- `private.pfa_claim_acknowledgement_batch(integer,integer)`
- `private.pfa_get_acknowledgement_send_context(uuid,uuid)`
- `private.pfa_finalize_acknowledgement_delivery(uuid,uuid,text,text,timestamptz)`

It must not inherit donor-table access, payment-runtime permissions, or webhook permissions.

## Provider and credential boundary

The acknowledgement provider module is intentionally absent. PFA must select and approve the channel/provider before an adapter is written. Provider secrets must be separate Render environment variables for the acknowledgement worker only. Do not reuse the public API's database credential or Razorpay credentials.

The refund worker requires its own Razorpay Test Mode credentials for staging and its own restricted database credential. Production credentials must not be introduced during staging preparation.

## Render deployment shape — proposed, not created

Use separate Background Worker services, not the public web service:

1. **PFA refund worker** — command `npm run refund-worker`; dedicated worker database credentials and Razorpay Test Mode credentials; no public HTTP port.
2. **PFA acknowledgement worker** — command `npm run acknowledgement-worker`; dedicated acknowledgement database credentials plus the selected provider adapter and its provider-specific secrets; no public HTTP port.

Both services must have auto-deploy disabled until reviewed. The refund worker requires both `REFUND_SUBMISSION_DATABASE_URL` and `REFUND_RECONCILIATION_DATABASE_URL`; never set a shared `DATABASE_URL` as a substitute. Do not point either pool at the live PFA database. Do not start either service while the identity, provider, and staging evidence gates below remain open.

## Required pre-deployment evidence

- [x] Refund worker code uses separate submission and reconciliation pools; startup tests cover pool separation and fail-closed configuration.
- [ ] Separate PostgreSQL LOGIN identities exist for each worker capability and are members only of their intended NOLOGIN API group(s).
- [ ] Runtime identities have no direct table/sequence privileges and no membership in function-owner roles.
- [ ] PostgreSQL 17 tests prove each LOGIN can execute its allowlist and cannot execute other worker, webhook, public-intake, or staff functions.
- [ ] Staging database URLs are configured separately in Render and validated without exposing their values.
- [ ] Acknowledgement provider and channel are approved; adapter implements provider idempotency and safe error handling.
- [ ] Worker configuration/startup tests prove missing credentials, invalid provider module, and invalid configuration fail closed without opening a pool or polling.
- [ ] Render Background Worker definitions and environment variable names are reviewed; secrets are entered directly in Render and never copied into GitHub or chat.
- [ ] Test Mode evidence covers refund submission, uncertain outcomes, reconciliation, duplicate handling, webhook processing, and acknowledgement suppression/retry before any production proposal.
- [ ] Shutdown, monitoring, stuck-claim recovery, and manual-review procedures are documented and tested.

## Current decision

**Both workers remain disabled.** The acknowledgement runner/bootstrap is committed and the payment CI workflow has passed its PostgreSQL 17 job plus the two other database validation workflows. Those CI results validate the current disposable test suite; they do not establish production role provisioning, provider connectivity, Render deployment, donor-message delivery, or refund readiness.

No SQL in this document has been applied to Supabase. No Render worker has been created. No donor communications or refunds have been sent.
