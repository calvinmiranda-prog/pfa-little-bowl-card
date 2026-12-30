# AI-assisted engineering instructions

## Project context
This repository contains the PFA Little Bowl public sponsorship experience and a separate draft Razorpay payment backend. The Razorpay backend is not approved for production, is not deployed, and must remain isolated from the existing SBI UPI route and public poster experience.

## Non-negotiable safety rules
- Work only on the current feature branch. Never push directly to `main` or merge a pull request.
- Never deploy, run production migrations, activate checkout, change DNS, alter live SBI UPI settings, or send donor communications.
- Never request, print, commit, or expose secrets. Use fictional data and test credentials only.
- Never connect tests or local tooling to a production PFA or Sunfleurs database. Use disposable PostgreSQL or an explicitly approved isolated staging database.
- Preserve PFA's recorded policy decisions: any donation amount; any sponsorship date; no per-day sponsorship cap; phone/email optional; donor information limited to donation processing, records and necessary administration; optional communications require separate explicit consent; refunds are unconditional and no-reason.
- Do not invent policy wording, retention periods, donor obligations, or operational approvals. Mark unresolved policy questions as blockers.
- Keep existing SBI UPI and poster/share behaviour unchanged.

## Engineering workflow
1. Read the relevant code, tests, SQL drafts, README and pull-request history before changing anything.
2. State the specific defect or requirement and identify affected files and data flows.
3. Make the smallest coherent change on this branch.
4. Add or update regression tests for success, failure, replay/idempotency, concurrency and permission boundaries as applicable.
5. Run `npm ci --ignore-scripts --no-audit --no-fund` in `backend/`, then the full `npm test` suite and all repository CI checks.
6. Inspect the diff for secrets, PII exposure, privilege broadening, unsafe retries, and accidental changes to the public donation experience.
7. Report exact commands, test totals, failures, changed files, unresolved risks and release gates. Never claim a test or external integration passed unless its output proves it.

## Payment invariants
- Amounts must be derived from trusted database records, never browser-supplied values.
- Browser signature verification does not mark a payment paid; the verified signed webhook is authoritative.
- Provider timeouts and uncertain outcomes must be reconciled by stable receipt/idempotency key; never create a replacement order or refund blindly.
- Only exact provider payment, amount, currency and refund identifiers may reconcile a ledger entry.
- Refund worker actions must preserve PFA's no-questions-asked refund obligation and must not silently abandon failed or uncertain refunds.
- Keep API, refund-worker and acknowledgement-worker database roles separate, non-owner, non-superuser and least-privileged. Prefer narrow allowlisted database functions over direct table access.
- Do not weaken TLS verification, RLS, default privileges, role restrictions, consent checks, idempotency, audit trails or rate limits to make tests pass.

## Current known release gates
- Final PFA-approved privacy, consent and retention wording.
- Review and test of dedicated staging database login roles and exact grants.
- Isolated Razorpay Test Mode provider checks, including receipt lookup, browser Checkout, signed webhook, retry/timeout and reconciliation.
- Refund submission/reconciliation worker operational wiring and safe donor recovery/status path.
- Acknowledgement provider adapter, worker deployment and delivery evidence.
- End-to-end browser tests against a private staging backend.
- Human review and explicit release approval before merge or deployment.
