import { z } from "zod";
import { validateFlexibleDonationAmount } from "./donation-request-validation.js";
import { decodeRefundCapability } from "./refund-capability.js";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const refundCapabilitySchema = z.string().refine((value) => decodeRefundCapability(value) !== null);
const withinWordLimit = (value, limit) => value.trim().length === 0 || value.trim().split(/\s+/u).length <= limit;
const consentInputSchema = z.array(z.object({
  purpose: z.string().min(1),
  channel: z.enum(["email", "whatsapp", "sms"]),
  consented: z.boolean(),
}).strict()).max(10);

function contactSchema(policy) {
  const phone = policy.contactFields.phone === "required"
    ? z.string().trim().min(5).max(30)
    : policy.contactFields.phone === "optional"
      ? z.string().trim().min(5).max(30).optional()
      : z.never().optional();
  const email = policy.contactFields.email === "required"
    ? z.string().trim().email().max(254)
    : policy.contactFields.email === "optional"
      ? z.string().trim().email().max(254).optional()
      : z.never().optional();
  return { donorName: z.string().trim().min(1).max(120), phone, email };
}

function validateConsents(consents, policy) {
  const parsed = consentInputSchema.safeParse(consents ?? []);
  if (!parsed.success) return { ok: false, reason: "invalid_consent_input" };
  const approved = new Map(policy.consentRules.map((rule) => [rule.purpose + ":" + rule.channel, rule]));
  const seen = new Set();
  for (const entry of parsed.data) {
    const key = entry.purpose + ":" + entry.channel;
    const rule = approved.get(key);
    if (!rule || seen.has(key)) return { ok: false, reason: "unapproved_or_duplicate_consent" };
    if (rule.required && entry.consented !== true) return { ok: false, reason: "required_consent_missing" };
    seen.add(key);
  }
  for (const [key, rule] of approved) {
    if (rule.required && !seen.has(key)) return { ok: false, reason: "required_consent_missing" };
  }
  return { ok: true, events: parsed.data.map((entry) => {
    const rule = approved.get(entry.purpose + ":" + entry.channel);
    return {
      purpose: entry.purpose,
      channel: entry.channel,
      consented: entry.consented,
      wordingVersion: rule.wordingVersion,
      policyVersion: policy.version,
    };
  }) };
}

/**
 * Parse a public sponsor-day request. Donor-entered amount is accepted in INR paise.
 */
export function buildSponsorDaySubmission(input, policy) {
  if (!policy?.sponsorDay?.enabled) return { ok: false, status: 503, reason: "sponsor_day_disabled" };
  const schema = z.object({
    sponsorshipDate: dateSchema,
    amountPaise: z.number().int().min(100).safe(),
    ...contactSchema(policy),
    dedicationCategory: z.enum(policy.sponsorDay.allowedCategories),
    dedicationMessage: z.string().trim().max(policy.sponsorDay.maxMessageLength).refine((value) => withinWordLimit(value, policy.sponsorDay.maxMessageWords), "Message exceeds the approved word limit.").optional(),
    privacyNoticeAccepted: z.literal(true),
    refundCapability: refundCapabilitySchema,
    consents: consentInputSchema.optional(),
  }).strict();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, reason: "invalid_sponsor_day_request", issues: parsed.error.issues };
  const consent = validateConsents(parsed.data.consents, policy);
  if (!consent.ok) return { ok: false, status: 400, reason: consent.reason };
  const { consents, privacyNoticeAccepted, refundCapability, ...request } = parsed.data;
  return {
    ok: true,
    refundCapability,
    request: {
      ...request,
      currency: "INR",
      policyVersion: policy.version,
      privacyNoticeAccepted: true,
      privacyNoticeVersion: policy.privacyNoticeVersion,
      retentionScheduleId: policy.retentionScheduleId,
      retentionEffectiveAt: policy.retentionEffectiveAt,
    },
    consentEvents: consent.events,
  };
}

/** Flexible donation amount is checked in integer paise against the gateway minimum. */
export function buildFlexibleDonationSubmission(input, policy) {
  if (!policy?.flexibleDonation?.enabled) return { ok: false, status: 503, reason: "flexible_donation_disabled" };
  const schema = z.object({
    ...contactSchema(policy),
    amountPaise: z.number().int().positive().safe(),
    purpose: z.string().trim().max(policy.flexibleDonation.maxPurposeLength).optional(),
    dedicationMessage: z.string().trim().max(policy.flexibleDonation.maxMessageLength).refine((value) => withinWordLimit(value, policy.flexibleDonation.maxMessageWords), "Message exceeds the approved word limit.").optional(),
    privacyNoticeAccepted: z.literal(true),
    refundCapability: refundCapabilitySchema,
    consents: consentInputSchema.optional(),
  }).strict();
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, reason: "invalid_flexible_donation_request", issues: parsed.error.issues };
  const amount = validateFlexibleDonationAmount(parsed.data.amountPaise);
  if (!amount.ok) return { ok: false, status: 400, reason: amount.reason };
  const consent = validateConsents(parsed.data.consents, policy);
  if (!consent.ok) return { ok: false, status: 400, reason: consent.reason };
  const { consents, privacyNoticeAccepted, refundCapability, ...request } = parsed.data;
  return {
    ok: true,
    refundCapability,
    request: {
      ...request,
      amountPaise: amount.amountPaise,
      currency: "INR",
      policyVersion: policy.version,
      privacyNoticeAccepted: true,
      privacyNoticeVersion: policy.privacyNoticeVersion,
      retentionScheduleId: policy.retentionScheduleId,
      retentionEffectiveAt: policy.retentionEffectiveAt,
    },
    consentEvents: consent.events,
  };
}
