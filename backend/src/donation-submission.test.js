import test from "node:test";
import assert from "node:assert/strict";
import { resolveDonationPolicy } from "./donation-policy.js";
import { buildSponsorDaySubmission, buildFlexibleDonationSubmission } from "./donation-submission.js";

const NOW = new Date("2026-12-29T00:00:00.000Z");
const POLICY = {
  version: "policy-test-1",
  privacyNoticeVersion: "privacy-test-1",
  privacyNoticeText: "Test-only privacy notice text.",
  effectiveAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2027-12-28T00:00:00.000Z",
  retentionScheduleId: "retention-test",
  retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
  contactFields: { donorNameRequired: true, phone: "required", email: "optional" },
  consentRules: [
    { purpose: "receipt", channel: "email", wordingVersion: "receipt-v1", wording: "Receipt wording test.", required: false },
    { purpose: "marketing", channel: "whatsapp", wordingVersion: "marketing-v1", wording: "Marketing wording test.", required: false },
  ],
  sponsorDay: {
    enabled: true, amountPaise: 250000,
    allowedCategories: ["memorial", "birthday", "anniversary", "general"], maxMessageLength: 300,
  },
  flexibleDonation: {
    enabled: true, minimumPaise: 10000, maximumPaise: 1000000,
    incrementPaise: 10000, maxPurposeLength: 200, maxMessageLength: 300,
  },
};
const POLICY_RESOLVED = resolveDonationPolicy(POLICY, NOW).policy;

test("Sponsor-a-Day derives amount from policy and rejects client amount/currency", () => {
  const base = {
    sponsorshipDate: "2027-01-10", donorName: "Test Donor", phone: "9999999999",
    dedicationCategory: "birthday", privacyNoticeAccepted: true,
  };
  const result = buildSponsorDaySubmission(base, POLICY_RESOLVED);
  assert.equal(result.ok, true);
  assert.equal(result.request.amountPaise, 250000);
  assert.equal(result.request.currency, "INR");
  assert.equal(result.request.privacyNoticeAccepted, true);
  assert.equal(buildSponsorDaySubmission({ ...base, amountPaise: 1 }, POLICY_RESOLVED).ok, false);
  assert.equal(buildSponsorDaySubmission({ ...base, currency: "USD" }, POLICY_RESOLVED).ok, false);
});

test("Sponsor-a-Day requires configured contact and valid date", () => {
  const base = { sponsorshipDate: "2027-02-30", donorName: "Test", privacyNoticeAccepted: true, dedicationCategory: "general" };
  assert.equal(buildSponsorDaySubmission(base, POLICY_RESOLVED).ok, false);
  assert.equal(buildSponsorDaySubmission({ ...base, sponsorshipDate: "2027-02-28" }, POLICY_RESOLVED).ok, false);
});

test("Flexible donation enforces minimum, maximum and increment in paise", () => {
  const base = { donorName: "Test Donor", phone: "9999999999", privacyNoticeAccepted: true };
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 10000 }, POLICY_RESOLVED).ok, true);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 10001 }, POLICY_RESOLVED).ok, false);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 10000 }, POLICY_RESOLVED).request.privacyNoticeAccepted, true);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 1000001 }, POLICY_RESOLVED).ok, false);
});

test("unapproved and duplicate consent submissions are rejected", () => {
  const base = { donorName: "Test", phone: "9999999999", amountPaise: 10000, privacyNoticeAccepted: true };
  assert.equal(buildFlexibleDonationSubmission({ ...base, consents: [{ purpose: "marketing", channel: "email", consented: true }] }, POLICY_RESOLVED).ok, false);
  assert.equal(buildFlexibleDonationSubmission({ ...base, consents: [
    { purpose: "receipt", channel: "email", consented: true },
    { purpose: "receipt", channel: "email", consented: true },
  ] }, POLICY_RESOLVED).ok, false);
});

test("optional consent events retain the approved wording and policy version", () => {
  const result = buildFlexibleDonationSubmission({
    donorName: "Test", phone: "9999999999", amountPaise: 10000, privacyNoticeAccepted: true,
    consents: [{ purpose: "marketing", channel: "whatsapp", consented: false }],
  }, POLICY_RESOLVED);
  assert.equal(result.ok, true);
  assert.deepEqual(result.consentEvents, [{
    purpose: "marketing", channel: "whatsapp", consented: false,
    wordingVersion: "marketing-v1", policyVersion: "policy-test-1",
  }]);
});

test("disabled donation types fail closed", () => {
  const disabled = { ...POLICY_RESOLVED, sponsorDay: { ...POLICY_RESOLVED.sponsorDay, enabled: false } };
  assert.equal(buildSponsorDaySubmission({}, disabled).status, 503);
});
