# PFA Website and Little Bowl — Pre-launch Test Plan

**Status:** Test plan only. No tests against the live PFA service have been run.  
**Target:** Development replacement on `pfa-main-website`.  
**Production rule:** Do not change DNS, replace the live Little Bowl app, accept real payments, or migrate donor records until PFA approval and all applicable tests pass.

## 1. Test environments and safety

- Use a dedicated PFA test project and test credentials only.
- Never point test forms or scripts at either Sunfleurs Supabase project.
- Use fictional donor names, phone numbers, email addresses and payment references.
- Use gateway sandbox mode; never initiate a real charge during QA.
- Keep production secrets out of browser code, repository files, screenshots and logs.
- Record build/commit, browser/device, test date, expected result, actual result and evidence for each test.
- Mark tests **Blocked** where the dedicated PFA backend, approved content, gateway sandbox or test accounts are not yet available.

## 2. Public website checks

| ID | Test | Expected result |
|---|---|---|
| WEB-01 | Open homepage on Android mobile | Page loads without horizontal scrolling or clipped content. |
| WEB-02 | Open homepage on desktop | Navigation, sections and footer display correctly. |
| WEB-03 | Use every navigation link | Each link reaches the correct section; no dead anchors. |
| WEB-04 | Check page title, description and social preview metadata | PFA identity and canonical URL are correct. |
| WEB-05 | Inspect every image and caption | Only PFA-approved or licensed images are used; captions are accurate. |
| WEB-06 | Check contact details | Helpline, hours, email and address match PFA's written approval. |
| WEB-07 | Check emergency wording | No promise of guaranteed pickup, treatment or immediate response. |
| WEB-08 | Keyboard navigation and screen reader labels | Interactive elements are reachable and meaningfully labelled. |

## 3. Little Bowl journey and share-card checks

| ID | Test | Expected result |
|---|---|---|
| LB-01 | Open Little Bowl from the main PFA navigation | Opens the Little Bowl section or approved card destination, not an unrelated homepage. |
| LB-02 | Copy/share the card link from Android | Shared URL is the canonical card URL, not merely the main PFA homepage. |
| LB-03 | Open the shared link in WhatsApp | The exact card opens in the in-app browser. |
| LB-04 | Open the shared link in Chrome | The same card opens directly. |
| LB-05 | Inspect WhatsApp link preview | Correct card title, description and approved image appear. |
| LB-06 | Refresh the card URL | The card remains available at the same URL. |
| LB-07 | Use browser back from the card | Returns to the previous page without redirect loops. |
| LB-08 | Test a malformed or unknown card path | A safe not-found page appears; no unrelated redirect. |
| LB-09 | Verify mobile layout | Card, donation details and actions fit small screens. |

**Release blocker:** The known share-button defect is not considered fixed until LB-02, LB-03 and LB-04 pass on an actual Android device and the exact shared URL is recorded.

## 4. Donation and sponsorship form checks

| ID | Test | Expected result |
|---|---|---|
| PAY-01 | Submit a valid sponsor-a-day test request | A pending request is stored once and a safe reference is shown. |
| PAY-02 | Submit a duplicate request for the same date | Server applies PFA's approved one/multiple-sponsor rule consistently. |
| PAY-03 | Submit an invalid date or malformed contact detail | Validation error; no record created. |
| PAY-04 | Submit a donation below/above approved limits | Server rejects it using PFA-approved limits. |
| PAY-05 | Alter amount in browser developer tools | Server ignores client price and calculates from approved configuration. |
| PAY-06 | Leave all optional communication consents unticked | No marketing or reminder consent is recorded. |
| PAY-07 | Opt in to one channel and purpose only | Only that exact consent is stored. |
| PAY-08 | Submit repeated requests rapidly | Rate limit/abuse controls prevent uncontrolled submissions. |

All amount values, date rules and donation limits remain **Blocked** pending PFA confirmation.

## 5. Payment verification checks

| ID | Test | Expected result |
|---|---|---|
| GW-01 | Create a sandbox payment order | Server derives amount and currency from the stored request. |
| GW-02 | Simulate valid signed success webhook | Payment becomes verified once; acknowledgement is generated once. |
| GW-03 | Simulate invalid webhook signature | Event is rejected; payment remains unverified. |
| GW-04 | Replay the same webhook event | No duplicate payment transition or acknowledgement. |
| GW-05 | Send a mismatched amount or currency | Payment is not marked paid; event is flagged for review. |
| GW-06 | Visit browser success/return URL without a valid webhook | Payment remains unverified. |
| GW-07 | Simulate failed and refunded transactions | State transitions are recorded without erasing prior evidence. |
| GW-08 | Verify an offline payment as an unauthorised role | Request is denied and audited. |

Do not launch payment collection until the merchant account, gateway, webhook verification, refund handling and PFA finance workflow are approved and tested.

## 6. Privacy, access control and administration

- Anonymous visitors cannot read donor, payment, acknowledgement, consent, reminder, volunteer or rescue records.
- A staff member can access only the records permitted by their approved role.
- Deactivated staff lose access.
- Attempts to change role, organisation, payment status or ownership from the browser are rejected.
- Every sensitive admin action creates an audit record with actor, action, timestamp and outcome.
- No service-role key, gateway secret or webhook secret appears in HTML, JavaScript, network responses or Git history.
- Public calendar responses contain availability only, never donor names or private details.
- Logs and error responses do not expose secrets, full payment data or unnecessary personal information.

## 7. Migration and cutover checks

1. Export the existing Little Bowl records before migration.
2. Record source counts and totals separately for sponsorship requests and flexible donation requests.
3. Preserve original record IDs or a durable source-ID mapping.
4. Import into the dedicated PFA environment using a repeatable, logged process.
5. Compare source and destination counts, dates, amounts, contact details, consent states and payment statuses.
6. Investigate every mismatch; do not silently discard or merge records.
7. Verify the share-card URL and every historical link that PFA intends to preserve.
8. Run the complete public and admin test suites against the replacement.
9. Obtain PFA's written content, finance, privacy and launch approvals.
10. Obtain explicit approval before DNS cutover. Keep the existing live experience available until the replacement is confirmed stable and reconciled.

## 8. Current blockers

- Supabase connection currently exposes only the Sunfleurs Core CRM organisation; PFA organisation access must be restored.
- A separate PFA project and its cost require review and explicit approval before creation.
- PFA must approve public copy, photos, contact details, programme descriptions and address.
- PFA must confirm sponsorship amount, date reservation rules, donation limits and payment/acknowledgement wording.
- Gateway merchant account and sandbox credentials are not yet confirmed.
- Existing Little Bowl data export and source API behaviour must be inspected before migration.
- No production deployment, payment processing, live migration or DNS change is authorised by this test plan.

## 9. Test result record

For each test, record:

- Test ID:
- Build/commit:
- Date and tester:
- Device/browser:
- Result: Pass / Fail / Blocked
- Evidence:
- Defect/reference:
- Retest result:

A release is not approved while any critical security, payment, privacy, data-reconciliation or share-link test is failing or unverified.
