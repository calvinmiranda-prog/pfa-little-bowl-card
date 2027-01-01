# PFA Little Bowl — approved policy configuration handoff

**Status: working approval record. Proposed settings accepted by the project representative; formal PFA sign-off and final privacy notice remain outstanding. Not a live policy and not deployable configuration.**  
Repository branch: `razorpay-backend-prep`

This handoff maps PFA's signed privacy/retention approval into the exact configuration fields currently required by `backend/src/donation-policy.js`. Do not place this template in Render's `PFA_DONATION_POLICY_JSON` environment variable. Replace every bracketed item only with PFA-approved text and values.

## 1. Decisions already recorded for PFA

The following PFA policy decisions are already recorded and should not be reopened unless PFA formally changes them:

- Sponsor a Day is the primary donation purpose.
- Donors may choose any sponsorship date; there is no per-day sponsorship limit.
- PFA imposes no minimum or maximum donation amount.
- Phone number and email address are optional.
- Donor name is required in the current form.
- A donor asking for a refund is to be refunded, no questions asked.
- General/flexible donations are enabled in addition to Sponsor a Day; Sponsor a Day remains the primary donation purpose.
- Optional donor message maximum: 300 words. The current backend field is character-based, so implementation must enforce a true 300-word limit rather than setting 300 characters.
- Privacy enquiries contact: Latha, Secretary, PFA; pfatvm7700@gmail.com; +91 90616 07700.
- Proposed policy version: `PFA-LB-1.0`.
- Proposed retention schedule ID: `PFA-LB-RET-1.0`.
- Proposed effective date: 5 January 2027, subject to formal PFA approval.
- Marketing or reminder communications are not automatic; channel-specific consent must be optional and explicit.

**Gateway distinction:** Razorpay currently requires at least ₹1 for an online transaction. This is a payment-provider technical floor, not a PFA donation policy limit. The existing SBI UPI route remains separate and unchanged.

## 2. Items for PFA approval or supply

1. Final privacy notice text and version identifier.
2. Effective date/time and review/expiry date/time for the notice/policy.
3. Retention schedule ID, effective date/time and the approved retention periods.
4. Final confirmation of the privacy contact details for publication (currently supplied: Latha, Secretary; pfatvm7700@gmail.com; +91 90616 07700).
5. Exact optional acknowledgement wording and channel (email/WhatsApp/SMS) if PFA wants electronic acknowledgements.
6. Whether any optional reminder or marketing consent is offered. If not, approve an empty consent-rules list.
7. Confirmation of permitted Sponsor-a-Day dedication categories and message length.
8. Confirmation of flexible-donation availability and its purpose/message limits.
9. Authorised PFA approver, designation, date and signed approval evidence.

Do not mark any communication consent as required merely to make a form submit. Receipt acknowledgement and marketing are distinct purposes.

## 3. Configuration field mapping

| Configuration field | PFA-approved input |
|---|---|
| `version` | `PFA-LB-1.0` (proposed) |
| `privacyNoticeVersion` | `PFA-PRIVACY-1.0` (proposed; confirm with final notice) |
| `privacyNoticeText` | [Complete approved privacy notice text] |
| `effectiveAt` | `2027-01-05T00:00:00+05:30` (proposed; subject to formal approval) |
| `expiresAt` | [ISO 8601 timestamp with timezone, later than effectiveAt] |
| `retentionScheduleId` | `PFA-LB-RET-1.0` (proposed) |
| `retentionEffectiveAt` | `2027-01-05T00:00:00+05:30` (proposed; subject to formal approval) |
| `contactFields` | donor name required; phone optional; email optional |
| `consentRules` | [Exact approved purpose/channel/wording/version; optional only] |
| `sponsorDay.enabled` | true, subject to PFA approval |
| `sponsorDay.allowedCategories` | [Approved subset of memorial, birthday, anniversary, general] |
| `sponsorDay.maxMessageLength` | Must be implemented to enforce 300 words; current schema is character-based and needs a compatible code change. |
| `flexibleDonation.enabled` | `true` (project representative confirmed) |
| `flexibleDonation.maxPurposeLength` | [Approved integer 0–500] |
| `flexibleDonation.maxMessageLength` | Must be implemented to enforce 300 words; current schema is character-based and needs a compatible code change. |

## 4. Consent configuration rules

The backend accepts these purposes: `receipt`, `transactional_update`, `reminder`, `annual_reminder`, `marketing`.

The backend accepts these channels: `email`, `whatsapp`, `sms`.

For every configured consent rule PFA must supply:
- purpose;
- channel;
- wording version;
- exact wording shown to the donor;
- whether it is required.

Recommended safe default for PFA review: no marketing/reminder consent rules unless PFA explicitly chooses to offer them. If electronic receipts are offered, make the choice optional and record the channel-specific wording. The backend rejects duplicate purpose/channel pairs.

## 5. Technical configuration validation

Before the policy can enable public intake, the backend validates that:
- all required fields are present and no unrecognised fields are added;
- timestamps include timezone offsets;
- expiry is later than the effective timestamp;
- the policy is currently effective and not expired;
- consent purpose/channel pairs are unique;
- phone and email settings match PFA's optional-contact decision;
- the privacy notice and retention schedule identifiers are supplied.

Missing, malformed, future-effective or expired policy configuration disables public donation intake.

## 6. Approval record

**Privacy contact:** Latha, Secretary; pfatvm7700@gmail.com; +91 90616 07700

**Proposed privacy notice version:** `PFA-PRIVACY-1.0`

**Approved privacy notice version:** __________________________

**Approved retention schedule ID:** __________________________

**Effective date:** _________________________________________

**Approver name and designation:** ___________________________

**PFA authorisation / resolution reference:** _________________

**Signature and date:** _____________________________________

## 7. Implementation boundary

After signed approval is received, the engineering steps are:

1. Convert the signed notice, schedule and consent wording into a validated policy JSON configuration.
2. Review the configuration against the backend schema and existing PFA decisions.
3. Configure it in the private staging environment only.
4. Verify that the public policy endpoint returns the approved wording and that intake remains disabled if the configuration is invalid or expired.
5. Continue the restricted database role and payment lifecycle staging work.
6. Keep live Razorpay activation separate from policy approval; policy approval alone is not payment release approval.

No donor data, payment credentials or private keys belong in this document or in the public repository.
