import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveDonationPolicy,
  resolveSponsorDayTerms,
  resolveFlexibleDonationTerms,
} from "./donation-policy.js";

const NOW = new Date("2026-12-29T00:00:00.000Z");
const VALID_POLICY = {
  version: "pfa-policy-test-1",
  privacyNoticeVersion: "privacy-test-1",
  privacyNoticeText: "Test-only privacy notice text.",
  effectiveAt: "2026-12-28T00:00:00.000Z",
  expiresAt: "2027-12-28T00:00:00.000Z",
  retentionScheduleId: "approved-retention-test",
  retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
  contactFields: { donorNameRequired: true, phone: "optional", email: "optional" },
  consentRules: [{
    purpose: "receipt", channel: "email", wordingVersion: "receipt-v1",
    wording: "Test-only approved receipt wording.", required: false,
  }],
  sponsorDay: {
    enabled: true,
    allowedCategories: ["memorial", "birthday", "anniversary", "general"],
    maxMessageLength: 12000, maxMessageWords: 300,
  },
  flexibleDonation: {
    enabled: true, maxPurposeLength: 200, maxMessageLength: 12000, maxMessageWords: 300,
  },
};

test("missing policy fails closed", () => {
  assert.deepEqual(resolveDonationPolicy(undefined, NOW), { enabled: false, reason: "policy_missing", policy: null });
});

test("malformed JSON fails closed", () => {
  assert.equal(resolveDonationPolicy("{not-json", NOW).reason, "policy_invalid_json");
});

test("incomplete policy fails closed rather than supplying defaults", () => {
  const incomplete = { ...VALID_POLICY };
  delete incomplete.retentionScheduleId;
  const result = resolveDonationPolicy(incomplete, NOW);
  assert.equal(result.enabled, false);
  assert.equal(result.reason, "policy_invalid");
});

test("not-yet-effective policy fails closed", () => {
  const future = { ...VALID_POLICY, effectiveAt: "2027-01-01T00:00:00.000Z" };
  assert.equal(resolveDonationPolicy(future, NOW).reason, "policy_not_yet_effective");
});

test("expired policy fails closed", () => {
  const expired = { ...VALID_POLICY, expiresAt: "2026-12-28T23:59:59.000Z" };
  assert.equal(resolveDonationPolicy(expired, NOW).reason, "policy_expired");
});

test("obsolete fixed amount bounds are rejected by strict policy schema", () => {
  const invalid = { ...VALID_POLICY, flexibleDonation: { ...VALID_POLICY.flexibleDonation, maximumPaise: 5000 } };
  assert.equal(resolveDonationPolicy(invalid, NOW).reason, "policy_invalid");
});

test("SMS is accepted as an optional consent channel", () => {
  const result = resolveDonationPolicy({ ...VALID_POLICY, consentRules: [{ purpose: "transactional_update", channel: "sms", wordingVersion: "sms-v1", wording: "SMS is optional.", required: false }] }, NOW);
  assert.equal(result.enabled, true);
  assert.equal(result.policy.consentRules[0].channel, "sms");
});

test("duplicate consent purpose/channel entries fail closed", () => {
  const invalid = { ...VALID_POLICY, consentRules: [...VALID_POLICY.consentRules, ...VALID_POLICY.consentRules] };
  assert.equal(resolveDonationPolicy(invalid, NOW).reason, "policy_invalid");
});


test("policy may explicitly collect neither phone nor email", () => {
  const noContact = {
    ...VALID_POLICY,
    contactFields: { donorNameRequired: true, phone: "not_collected", email: "not_collected" },
    consentRules: [],
  };
  const result = resolveDonationPolicy(noContact, NOW);
  assert.equal(result.enabled, true);
  assert.equal(result.policy.contactFields.phone, "not_collected");
  assert.equal(result.policy.contactFields.email, "not_collected");
  assert.deepEqual(result.policy.consentRules, []);
});

test("valid policy returns server-owned sponsor terms and INR currency", () => {
  const result = resolveDonationPolicy(JSON.stringify(VALID_POLICY), NOW);
  assert.equal(result.enabled, true);
  assert.deepEqual(resolveSponsorDayTerms(result.policy), {
    minimumAmountPaise: 100, currency: "INR",
    allowedCategories: ["memorial", "birthday", "anniversary", "general"],
    maxMessageLength: 12000, maxMessageWords: 300, policyVersion: "pfa-policy-test-1",
    privacyNoticeVersion: "privacy-test-1",
  });
});

test("disabled donation type produces no terms", () => {
  const policy = { ...VALID_POLICY, sponsorDay: { ...VALID_POLICY.sponsorDay, enabled: false } };
  const result = resolveDonationPolicy(policy, NOW);
  assert.equal(result.enabled, true);
  assert.equal(resolveSponsorDayTerms(result.policy), null);
  assert.notEqual(resolveFlexibleDonationTerms(result.policy), null);
});

test("flexible donation terms expose only approved bounds and increment", () => {
  const result = resolveDonationPolicy(VALID_POLICY, NOW);
  assert.deepEqual(resolveFlexibleDonationTerms(result.policy), {
    minimumAmountPaise: 100, currency: "INR", maxPurposeLength: 200, maxMessageLength: 12000, maxMessageWords: 300,
    policyVersion: "pfa-policy-test-1", privacyNoticeVersion: "privacy-test-1",
  });
});
