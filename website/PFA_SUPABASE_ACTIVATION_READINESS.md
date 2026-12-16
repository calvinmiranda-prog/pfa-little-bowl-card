# PFA Supabase Pro — Activation Readiness Checklist

**Purpose:** Decide when to activate Supabase Pro and create the dedicated PFA backend.  
**Current state:** PFA organisation is connected to ChatGPT; organisation plan is Free; no PFA projects are listed. The Free project creation attempt was rejected because the account has reached its two-active-free-project allowance.  
**Safety:** Do not pause, transfer, or modify either Sunfleurs project. Do not upgrade PFA or create a project until the activation gate below is satisfied.

## What is already prepared

- PFA database design: `PFA_DATABASE_DESIGN.md`
- Draft migration SQL: `PFA_DATABASE_MIGRATION_DRAFT.sql` (not executed; requires review)
- Backend API contract: `PFA_BACKEND_API_SPEC.md`
- Website draft and content approval checklist
- Little Bowl migration specification
- Pre-launch test plan

## Decisions PFA must confirm before activation

| Decision | Current status | Why it matters |
|---|---|---|
| Sponsor-a-day amount | **₹4,000 per sponsor approved by the user.** PFA's final operational confirmation should be recorded before public launch. | Server-side amount and payment order |
| One or multiple sponsors per date | **Multiple sponsors per date approved by the user.** Daily capacity or contribution limit still needs PFA confirmation. | Calendar availability and booking rules |
| Flexible donation minimum/maximum | **No maximum donation amount, as directed by the user.** Minimum amount remains to be confirmed; previous draft showed ₹100. | Server-side validation |
| Payment gateway and merchant account | Not confirmed | Sandbox setup, signed webhooks and settlement |
| Offline payment verification roles | Pending | Admin permissions and audit trail |
| Acknowledgement wording | Pending PFA approval | Must not imply tax/80G eligibility without confirmation |
| Reminder schedule and consent | Pending | Purpose-specific opt-in and opt-out |
| Admin/staff roles | Pending | Least-privilege access model |
| Public copy, images and contact details | Pending PFA approval | Website launch readiness |

### Confirmed sponsorship and donation rules

- A calendar date may receive contributions from more than one sponsor; a date must not be treated as exclusively reserved by the first sponsor.
- The contribution amount is **₹4,000 per sponsor**.
- The maximum number of sponsors or total contribution allowed for a date remains undecided and must be confirmed by PFA before implementing any capacity limit. Until then, do not invent a cap or promise unlimited capacity in public-facing copy.
- **Flexible donations have no maximum amount.** Do not impose the previous draft's ₹25,000 ceiling. The minimum amount is still undecided.

## Subscription and project creation sequence

1. Review the then-current Supabase Pro price and applicable taxes/fees in the PFA organisation's billing screen.
2. Confirm the organisation is **People for Animals (PFA)** before changing its plan.
3. Obtain the user's explicit approval of the displayed recurring price.
4. Activate Pro only when the project is ready to be created and implementation can begin.
5. Create a dedicated project named **PFA Little Bowl Platform** in Mumbai (`ap-south-1`).
6. Wait until Supabase reports the project as healthy.
7. Review and test the migration SQL before applying it. Do not blindly execute the current draft.
8. Enable and verify RLS, least-privilege grants, server-only writes, payment webhook verification and audit logging.
9. Run Supabase security/performance/health checks and test with fictional records.
10. Export the existing Little Bowl records and reconcile counts and values before any migration or cutover.

## Cost controls

- The earlier project-cost quote returned **US$0/month** for creating a project under the PFA Free plan; creation was blocked by the account-wide Free project allowance.
- The Pro plan was discussed at an indicative **US$25/month**, but price, tax and any additional compute/usage charges must be rechecked in the billing screen immediately before activation.
- The first default Micro compute instance may be covered by included compute credits, but verify the current quote and usage conditions.
- No paid plan, project, add-on, gateway, or other billable service is authorised by this document.

## Explicit go/no-go gate

Proceed with Pro activation only when:
- PFA's essential donation and sponsorship rules are confirmed;
- the gateway/merchant path is identified, or the first build phase is deliberately scoped without live payments;
- the database migration has been reviewed and a test plan is ready;
- the user has seen and explicitly approved the current recurring price and any relevant variable charges.

Until then, keep PFA on Free, keep the existing Little Bowl service running, and keep all PFA work separate from Sunfleurs.
