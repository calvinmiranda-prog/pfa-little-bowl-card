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
    enabled: true,
    allowedCategories: ["memorial", "birthday", "anniversary", "general"], maxMessageLength: 12000, maxMessageWords: 300,
  },
  flexibleDonation: {
    enabled: true, maxPurposeLength: 200, maxMessageLength: 12000, maxMessageWords: 300,
  },
};
const POLICY_RESOLVED = resolveDonationPolicy(POLICY, NOW).policy;

test("Sponsor-a-Day accepts donor-entered amount and rejects amounts below Razorpay minimum", () => {
  const base = {
    sponsorshipDate: "2027-01-10", amountPaise: 400000, donorName: "Test Donor", phone: "9999999999",
    dedicationCategory: "birthday", privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
  };
  const result = buildSponsorDaySubmission(base, POLICY_RESOLVED);
  assert.equal(result.ok, true);
  assert.equal(result.request.amountPaise, 400000);
  assert.equal(result.request.currency, "INR");
  assert.equal(result.request.privacyNoticeAccepted, true);
  assert.equal(buildSponsorDaySubmission({ ...base, amountPaise: 99 }, POLICY_RESOLVED).ok, false);
  assert.equal(buildSponsorDaySubmission({ ...base, currency: "USD" }, POLICY_RESOLVED).ok, false);
});

test("Sponsor-a-Day requires configured contact and valid date", () => {
  const base = { sponsorshipDate: "2027-02-30", amountPaise: 100, donorName: "Test", privacyNoticeAccepted: true, refundCapability: "A".repeat(43), dedicationCategory: "general" };
  assert.equal(buildSponsorDaySubmission(base, POLICY_RESOLVED).ok, false);
  assert.equal(buildSponsorDaySubmission({ ...base, sponsorshipDate: "2027-02-28" }, POLICY_RESOLVED).ok, false);
});

test("Flexible donation accepts any amount above gateway minimum without PFA cap", () => {
  const base = { donorName: "Test Donor", phone: "9999999999", privacyNoticeAccepted: true, refundCapability: "A".repeat(43) };
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 100 }, POLICY_RESOLVED).ok, true);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 99 }, POLICY_RESOLVED).ok, false);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 100 }, POLICY_RESOLVED).request.privacyNoticeAccepted, true);
  assert.equal(buildFlexibleDonationSubmission({ ...base, amountPaise: 1000000000000 }, POLICY_RESOLVED).ok, true);
});

test("optional SMS consent is accepted and retained as a versioned event", () => {
  const policy = { ...POLICY_RESOLVED, consentRules: [...POLICY_RESOLVED.consentRules, { purpose: "transactional_update", channel: "sms", wordingVersion: "sms-v1", wording: "SMS is optional.", required: false }] };
  const base = { donorName: "Test Donor", phone: "9999999999", amountPaise: 10000, privacyNoticeAccepted: true, refundCapability: "A".repeat(43) };
  const result = buildFlexibleDonationSubmission({ ...base, consents: [{ purpose: "transactional_update", channel: "sms", consented: false }] }, policy);
  assert.equal(result.ok, true);
  assert.equal(result.consentEvents[0].channel, "sms");
  assert.equal(result.consentEvents[0].consented, false);
});

test("unapproved and duplicate consent submissions are rejected", () => {
  const base = { donorName: "Test", phone: "9999999999", amountPaise: 10000, privacyNoticeAccepted: true, refundCapability: "A".repeat(43) };
  assert.equal(buildFlexibleDonationSubmission({ ...base, consents: [{ purpose: "marketing", channel: "email", consented: true }] }, POLICY_RESOLVED).ok, false);
  assert.equal(buildFlexibleDonationSubmission({ ...base, consents: [
    { purpose: "receipt", channel: "email", consented: true },
    { purpose: "receipt", channel: "email", consented: true },
  ] }, POLICY_RESOLVED).ok, false);
});

test("optional consent events retain the approved wording and policy version", () => {
  const result = buildFlexibleDonationSubmission({
    donorName: "Test", phone: "9999999999", amountPaise: 10000, privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
    consents: [{ purpose: "marketing", channel: "whatsapp", consented: false }],
  }, POLICY_RESOLVED);
  assert.equal(result.ok, true);
  assert.deepEqual(result.consentEvents, [{
    purpose: "marketing", channel: "whatsapp", consented: false,
    wordingVersion: "marketing-v1", policyVersion: "policy-test-1",
  }]);
});

test("donor may submit Sponsor-a-Day without phone or email when both are optional", () => {
  const noContactPolicy = resolveDonationPolicy({
    ...POLICY,
    contactFields: { donorNameRequired: true, phone: "optional", email: "optional" },
    consentRules: [],
  }, NOW).policy;
  const result = buildSponsorDaySubmission({
    sponsorshipDate: "2027-01-10", amountPaise: 100, donorName: "Test Donor",
    dedicationCategory: "general", privacyNoticeAccepted: true, refundCapability: "A".repeat(43),
  }, noContactPolicy);
  assert.equal(result.ok, true);
  assert.equal(result.request.phone, undefined);
  assert.equal(result.request.email, undefined);
  assert.deepEqual(result.consentEvents, []);
});

test("disabled donation types fail closed", () => {
  const disabled = { ...POLICY_RESOLVED, sponsorDay: { ...POLICY_RESOLVED.sponsorDay, enabled: false } };
  assert.equal(buildSponsorDaySubmission({}, disabled).status, 503);
});


test("donation submissions reject malformed or noncanonical refund capabilities", () => {
  const valid = {
    sponsorshipDate: "2027-01-10", amountPaise: 100, donorName: "Test Donor", phone: "9999999999",
    dedicationCategory: "general", privacyNoticeAccepted: true,
    refundCapability: Buffer.alloc(32).toString("base64url"),
  };
  assert.equal(buildSponsorDaySubmission(valid, POLICY_RESOLVED).ok, true);
  for (const token of ["A".repeat(42), "A".repeat(42) + "B", "A".repeat(44), "A".repeat(42) + "="]) {
    assert.equal(buildSponsorDaySubmission({ ...valid, refundCapability: token }, POLICY_RESOLVED).ok, false);
  }
});
