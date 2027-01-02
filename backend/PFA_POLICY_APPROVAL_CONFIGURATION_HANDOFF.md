# PFA Little Bowl — policy approval and configuration handoff

**Status: PFA signed approval received on 2 January 2027. The retention schedule is approved. The privacy notice is approved with amendments; the amendments and final publication text must be confirmed before policy JSON is activated.**  
Repository branch: `razorpay-backend-prep`

The signed PFA Little Bowl Privacy Notice and Donor Data Retention Schedule supplied by the user are the approval evidence. Both are signed by Latha Indira, Secretary, PFA, and bear the PFA seal. The signed date is read as 2 January 2027.

## 1. Signed retention schedule

The following periods are transcribed from the signed schedule and replace the earlier proposed periods:

| Record category | Approved retention period | Approved handling |
|---|---|---|
| Donation and accounting records | 8 financial years | Retain securely for accounting, audit and applicable legal requirements. |
| Payment transaction references and reconciliation records | 8 financial years | Retain transaction identifiers, amount, date, status and reconciliation records. Do not retain card or banking credentials. |
| Refund requests and refund records | 8 financial years | Retain request, decision, transaction references and refund outcome. |
| Donor name and contact details | 8 financial years where required with the donation record | Restrict access; remove optional contact details earlier if no longer required and legally permissible. |
| Communication consent records | While consent is active and for 3 years after withdrawal or last relevant communication | Retain evidence of consent, wording version, channel, date and withdrawal. |
| General donor enquiries | 2 years after closure | Delete or anonymise when no longer needed, unless linked to a dispute or financial record. |
| Technical security and access logs | 12 months | Restrict access and redact personal information where practicable. |
| Uncompleted donation attempts | 90 days | Delete or anonymise where no payment or accounting obligation requires retention. |
| Backups containing donor information | Rolling 90-day cycle | Allow expired records to age out through backup rotation, subject to secure backup controls. |

The signed schedule also records these principles: retain only information necessary for the stated purpose; restrict donor-record access to authorised PFA personnel; do not retain payment credentials such as card numbers, CVVs, UPI PINs or banking passwords; do not use optional donor contact details for marketing without separate recorded consent; suspend routine deletion where there is a legal hold, audit, investigation or active dispute; periodically review deletion/anonymisation; and apply the same approved retention rules to relevant service-provider copies, subject to contractual and legal obligations.

**Approved retention schedule ID:** `PFA-LB-RET-1.0` (project identifier assigned for implementation; confirm if PFA uses a different internal ID).  
**Approval date:** 2 January 2027.  
**Approver:** Latha Indira, Secretary, PFA.

## 2. Privacy notice approval and outstanding amendment confirmation

The signed document is titled **PFA Little Bowl Privacy Notice** and is signed/sealed by PFA. Its approval line states that PFA approves the privacy notice **with amendments**. The supplied page does not enumerate those amendments.

Accordingly:
- The signed approval is recorded; it must not be described as an unconditional approval of the unamended draft.
- Obtain the exact amendments from Latha/PFA and incorporate them into the publication copy.
- Confirm the final privacy contact details against the signed notice before publishing. The signed notice appears to contain a mobile number different from the previously recorded project contact; do not silently replace either contact.
- Assign/confirm the final privacy notice version and effective date with PFA. The previously proposed `PFA-PRIVACY-1.0` and 5 January 2027 effective date are not treated as confirmed by the signed pages.

The signed notice describes the donation data collected and purposes including donation recording/reconciliation, payment confirmation, sponsorship date management, tax-exemption documentation where applicable, donor enquiries, refund processing, financial/audit records and legal obligations. It says promotional communications are not automatic and optional communication consent must be separately recorded. It describes payment providers as handling payment credentials and says PFA should not collect or store those credentials.

## 3. Other PFA decisions already recorded

- Sponsor a Day is the primary donation purpose.
- Donors may choose any sponsorship date; there is no per-day sponsorship limit.
- PFA imposes no minimum or maximum donation amount.
- Donor name is required in the current form; phone and email are optional.
- A donor asking for a refund is to be refunded, no questions asked.
- General/flexible donations are enabled in addition to Sponsor a Day; Sponsor a Day remains the primary donation purpose.
- Optional donor message maximum: 300 words. The backend enforces a true 300-word limit, with a separate 12,000-character safety ceiling.
- Marketing or reminder communications are not automatic; channel-specific consent must be optional and explicit.

**Gateway distinction:** Razorpay's online transaction floor is a payment-provider technical constraint, not a PFA donation policy limit. The existing SBI UPI route remains separate and unchanged.

## 4. Configuration field mapping

| Configuration field | Approved or pending input |
|---|---|
| `version` | `PFA-LB-1.0` — project value; confirm with PFA if it is an official version |
| `privacyNoticeVersion` | Pending final amendment text and PFA confirmation |
| `privacyNoticeText` | Pending incorporation of the amendments stated in the signed approval |
| `effectiveAt` | Pending PFA confirmation |
| `expiresAt` | Pending PFA confirmation |
| `retentionScheduleId` | `PFA-LB-RET-1.0`, subject to confirmation of identifier |
| `retentionEffectiveAt` | 2 January 2027 approval date recorded; confirm operational effective date with PFA |
| `contactFields` | Donor name required; phone optional; email optional; PAN optional where applicable for tax-exemption documentation |
| `consentRules` | No marketing/reminder consent unless PFA separately approves exact purpose, channel and wording |
| `sponsorDay.enabled` | true, as approved in project decisions |
| `sponsorDay.allowedCategories` | Confirm permitted categories before enabling any unapproved choices |
| `sponsorDay.maxMessageWords` | `300`; separate `12000`-character safety ceiling |
| `flexibleDonation.enabled` | `true` |
| `flexibleDonation.maxPurposeLength` | Pending approved value |
| `flexibleDonation.maxMessageWords` | `300`; separate `12000`-character safety ceiling |

## 5. Consent configuration rules

The backend accepts these purposes: `receipt`, `transactional_update`, `reminder`, `annual_reminder`, `marketing`.

The backend accepts these channels: `email`, `whatsapp`, `sms`.

For every configured consent rule PFA must supply the purpose, channel, wording version, exact wording shown to the donor, and whether it is required. Do not make marketing or reminder consent a condition of donation submission. The backend rejects duplicate purpose/channel pairs.

## 6. Technical configuration validation

Before policy configuration can enable public intake, validate that required fields are present; timestamps include timezone offsets; expiry is later than effective time; the policy is effective and not expired; consent purpose/channel pairs are unique; contact settings match PFA's optional-contact decision; and privacy notice and retention identifiers are supplied.

Missing, malformed, future-effective or expired policy configuration disables public donation intake.

## 7. Implementation boundary and next actions

1. Obtain the exact amendments referred to in the signed privacy notice approval.
2. Confirm the final privacy contact number/email, privacy notice version, effective date and expiry/review date with PFA.
3. Confirm the retention schedule identifier and effective date for system configuration.
4. Confirm permitted dedication categories and flexible-donation purpose/message limits.
5. Convert the final signed/amended notice and approved schedule into validated policy JSON.
6. Configure and verify it in staging first; keep public intake fail-closed if configuration is invalid or expired.
7. Continue restricted database-role and payment lifecycle staging work.
8. Keep live Razorpay activation separate from policy approval; this approval alone is not payment release approval.

No donor data, payment credentials or private keys belong in this document or in the public repository.
