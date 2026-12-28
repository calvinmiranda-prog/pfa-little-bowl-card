# PFA Little Bowl — staff application permission matrix (draft)

Status: proposal for PFA review. Not an approved access policy and not implemented in database or application code.

## Separation of access layers

- Supabase organisation/project roles control technical access to the infrastructure.
- PFA application roles control what an authenticated staff member can see and do inside the donation application.
- A Supabase Developer is not automatically a PFA Support user. A PFA Support user is not automatically a Supabase Developer.
- Never infer application privileges from Supabase membership, email domain, user metadata, or self-service signup.

## Proposed application roles

| Capability | Owner | Admin | Finance | Support | Viewer |
|---|---:|---:|---:|---:|---:|
| View donor name and contact details | Yes | Yes | Yes | Limited, enquiry-related | No by default |
| View donation/request status | Yes | Yes | Yes | Limited, operational status only | No by default |
| View payment amounts and ledger | Yes | Yes | Yes | No | No |
| Verify offline payments | Yes | Yes | Yes | No | No |
| Issue refunds / initiate reversals | Authorise | Authorise | Prepare/request only | No | No |
| Edit donor/request details | Yes | Yes | No, except approved finance annotations | Limited, non-financial corrections | No |
| Manage staff roles | Yes | Admin may manage non-owner roles | No | No | No |
| View audit history | Yes | Yes | Finance-relevant entries only | No | No |
| Export donor or financial data | Restricted, audited | Restricted, audited | Financial exports only, audited | No | No |
| Change system/payment configuration | Yes, with audit | Limited, audited | No | No | No |

## Support scope

Support may access only the minimum donor contact fields required to respond to an enquiry and the operational status needed to explain the request. Support must not see full payment instruments, bank details, complete financial ledger, internal risk notes, or bulk exports. Support cannot mark a payment paid, verify an offline transfer, issue a refund, change donation amounts, or grant roles.

All Support access should be attributable to an authenticated staff account and logged. Where possible, show only masked contact details until a staff member opens a specific enquiry.

## Owner and first-user provisioning

- The first PFA application Owner must be provisioned out-of-band by a trusted operator after verifying the person's identity and authority with PFA.
- Never allow public signup, user-editable metadata, or email address alone to assign Owner/Admin/Finance.
- Latha's Supabase organisation Owner status does not automatically create a PFA application Owner profile.
- Record the provisioning action in an immutable audit event. Require MFA for privileged staff accounts where supported.
- Owner role transfer, deactivation and recovery need a documented two-person or independently verified procedure.

## Technical implementation requirements

1. Create a field-level access matrix and role-specific server endpoints or carefully designed views. Do not grant broad SELECT on donor/payment base tables to all authenticated users.
2. Enforce permissions server-side on every request. UI hiding is not an access control.
3. Derive actor identity from the verified authentication session; never accept a browser-supplied actor UUID or role.
4. Audit sensitive reads, edits, exports, payment verification, refunds, role changes and configuration changes.
5. Apply least privilege to database credentials and keep service-role/database-owner credentials server-side only.
6. Test every role, inactive users, missing profiles, cross-account access, direct API calls, exports, and privilege escalation with fictional data.
7. Define retention, privacy notice, consent, breach response and staff offboarding before production.

## Decisions required from PFA

- Confirm whether Support should see donor names and phone/email for individual enquiries, or whether contact details must be masked until escalation.
- Confirm whether Finance may prepare refunds but require Owner/Admin approval.
- Confirm whether Viewer is needed and what non-personal aggregate reports it may access.
- Confirm who is authorised to hold the initial application Owner role and the recovery authority.

No database migration, role assignment, staff account creation, or production access change is authorised by this draft.
