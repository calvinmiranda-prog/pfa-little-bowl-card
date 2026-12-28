import { z } from "zod";

const positivePaise = z.number().int().positive().safe();
const nonBlank = z.string().trim().min(1);
const isoTimestamp = z.string().datetime({ offset: true });

const contactFieldRules = z.object({
  donorNameRequired: z.literal(true),
  phone: z.enum(["required", "optional", "not_collected"]),
  email: z.enum(["required", "optional", "not_collected"]),
}).strict().refine((rules) => rules.phone !== "not_collected" || rules.email !== "not_collected", {
  message: "At least one contact channel must be collected.",
});

const consentRule = z.object({
  purpose: z.enum(["receipt", "transactional_update", "reminder", "annual_reminder", "marketing"]),
  channel: z.enum(["email", "whatsapp"]),
  wordingVersion: nonBlank,
  wording: nonBlank,
  required: z.boolean(),
}).strict();

export const donationPolicySchema = z.object({
  version: nonBlank,
  privacyNoticeVersion: nonBlank,
  effectiveAt: isoTimestamp,
  expiresAt: isoTimestamp,
  retentionScheduleId: nonBlank,
  retentionEffectiveAt: isoTimestamp,
  contactFields: contactFieldRules,
  consentRules: z.array(consentRule).min(1),
  sponsorDay: z.object({
    enabled: z.boolean(),
    amountPaise: positivePaise,
    capacityPerDate: z.number().int().positive().safe().nullable(),
    allowedCategories: z.array(z.enum(["memorial", "birthday", "anniversary", "general"])).min(1),
    maxMessageLength: z.number().int().min(0).max(2000),
  }).strict(),
  flexibleDonation: z.object({
    enabled: z.boolean(),
    minimumPaise: positivePaise,
    maximumPaise: positivePaise,
    incrementPaise: positivePaise,
    maxPurposeLength: z.number().int().min(0).max(500),
    maxMessageLength: z.number().int().min(0).max(2000),
  }).strict(),
}).strict().superRefine((policy, ctx) => {
  if (Date.parse(policy.expiresAt) <= Date.parse(policy.effectiveAt)) {
    ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiry must follow the effective time." });
  }
  if (policy.flexibleDonation.maximumPaise < policy.flexibleDonation.minimumPaise) {
    ctx.addIssue({ code: "custom", path: ["flexibleDonation", "maximumPaise"], message: "Maximum must be at least minimum." });
  }
  if ((policy.flexibleDonation.maximumPaise - policy.flexibleDonation.minimumPaise)
      % policy.flexibleDonation.incrementPaise !== 0) {
    ctx.addIssue({ code: "custom", path: ["flexibleDonation", "incrementPaise"], message: "Increment must divide the amount range exactly." });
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
    amountPaise: policy.sponsorDay.amountPaise,
    currency: "INR",
    capacityPerDate: policy.sponsorDay.capacityPerDate,
    allowedCategories: [...policy.sponsorDay.allowedCategories],
    maxMessageLength: policy.sponsorDay.maxMessageLength,
    policyVersion: policy.version,
    privacyNoticeVersion: policy.privacyNoticeVersion,
  };
}

export function resolveFlexibleDonationTerms(policy) {
  if (!policy?.flexibleDonation?.enabled) return null;
  return {
    minimumPaise: policy.flexibleDonation.minimumPaise,
    maximumPaise: policy.flexibleDonation.maximumPaise,
    incrementPaise: policy.flexibleDonation.incrementPaise,
    currency: "INR",
    maxPurposeLength: policy.flexibleDonation.maxPurposeLength,
    maxMessageLength: policy.flexibleDonation.maxMessageLength,
    policyVersion: policy.version,
    privacyNoticeVersion: policy.privacyNoticeVersion,
  };
}
