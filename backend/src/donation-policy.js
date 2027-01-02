import { z } from "zod";

const nonBlank = z.string().trim().min(1);
const isoTimestamp = z.string().datetime({ offset: true });

const contactFieldRules = z.object({
  donorNameRequired: z.literal(true),
  phone: z.enum(["required", "optional", "not_collected"]),
  email: z.enum(["required", "optional", "not_collected"]),
}).strict();

const consentRule = z.object({
  purpose: z.enum(["receipt", "transactional_update", "reminder", "annual_reminder", "marketing"]),
  channel: z.enum(["email", "whatsapp", "sms"]),
  wordingVersion: nonBlank,
  wording: nonBlank,
  required: z.boolean(),
}).strict();

export const donationPolicySchema = z.object({
  version: nonBlank,
  privacyNoticeVersion: nonBlank,
  privacyNoticeText: nonBlank.max(12000),
  effectiveAt: isoTimestamp,
  expiresAt: isoTimestamp,
  retentionScheduleId: nonBlank,
  retentionEffectiveAt: isoTimestamp,
  contactFields: contactFieldRules,
  consentRules: z.array(consentRule),
  sponsorDay: z.object({
    enabled: z.boolean(),
    allowedCategories: z.array(z.enum(["memorial", "birthday", "anniversary", "general"])).min(1),
    maxMessageLength: z.number().int().min(0).max(12000),
    maxMessageWords: z.number().int().min(0).max(300),
  }).strict(),
  flexibleDonation: z.object({
    enabled: z.boolean(),
    maxPurposeLength: z.number().int().min(0).max(500),
    maxMessageLength: z.number().int().min(0).max(12000),
    maxMessageWords: z.number().int().min(0).max(300),
  }).strict(),
}).strict().superRefine((policy, ctx) => {
  if (Date.parse(policy.expiresAt) <= Date.parse(policy.effectiveAt)) {
    ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiry must follow the effective time." });
  }
  const keys = policy.consentRules.map((rule) => rule.purpose + ":" + rule.channel);
  if (new Set(keys).size !== keys.length) {
    ctx.addIssue({ code: "custom", path: ["consentRules"], message: "Consent purpose/channel pairs must be unique." });
  }
});

/** Missing, malformed, future or expired policy always disables public donation intake. */
export function resolveDonationPolicy(rawPolicy, now = new Date()) {
  if (rawPolicy === undefined || rawPolicy === null || rawPolicy === "") {
    return { enabled: false, reason: "policy_missing", policy: null };
  }
  let candidate = rawPolicy;
  if (typeof rawPolicy === "string") {
    try { candidate = JSON.parse(rawPolicy); }
    catch { return { enabled: false, reason: "policy_invalid_json", policy: null }; }
  }
  const parsed = donationPolicySchema.safeParse(candidate);
  if (!parsed.success) {
    return { enabled: false, reason: "policy_invalid", policy: null, issues: parsed.error.issues };
  }
  const currentTime = now instanceof Date ? now.getTime() : NaN;
  const effectiveTime = Date.parse(parsed.data.effectiveAt);
  const expiryTime = Date.parse(parsed.data.expiresAt);
  if (!Number.isFinite(currentTime) || currentTime < effectiveTime) {
    return { enabled: false, reason: "policy_not_yet_effective", policy: null };
  }
  if (currentTime >= expiryTime) {
    return { enabled: false, reason: "policy_expired", policy: null };
  }
  return { enabled: true, reason: null, policy: parsed.data };
}

export function resolveSponsorDayTerms(policy) {
  if (!policy?.sponsorDay?.enabled) return null;
  return {
    minimumAmountPaise: 100,
    currency: "INR",
    allowedCategories: [...policy.sponsorDay.allowedCategories],
    maxMessageLength: policy.sponsorDay.maxMessageLength,
    maxMessageWords: policy.sponsorDay.maxMessageWords,
    policyVersion: policy.version,
    privacyNoticeVersion: policy.privacyNoticeVersion,
  };
}

export function resolveFlexibleDonationTerms(policy) {
  if (!policy?.flexibleDonation?.enabled) return null;
  return {
    minimumAmountPaise: 100,
    currency: "INR",
    maxPurposeLength: policy.flexibleDonation.maxPurposeLength,
    maxMessageLength: policy.flexibleDonation.maxMessageLength,
    maxMessageWords: policy.flexibleDonation.maxMessageWords,
    policyVersion: policy.version,
    privacyNoticeVersion: policy.privacyNoticeVersion,
  };
}
