import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a real calendar date in YYYY-MM-DD format.");

const optionalText = z.string().trim().optional();

export const sponsorDayRequestSchema = z.object({
  sponsorshipDate: isoDate,
  donorName: z.string().trim().min(1),
  phone: optionalText,
  email: optionalText,
  dedicationCategory: z.enum(["memorial", "birthday", "anniversary", "general"]),
  dedicationMessage: optionalText,
}).strict();

/**
 * Amounts are server-owned policy, never accepted from browser input.
 * Return null when PFA has not yet approved and configured the policy.
 */
export function resolveSponsorDayAmount(config) {
  if (!config || !Number.isSafeInteger(config.amountPaise) || config.amountPaise <= 0) {
    return null;
  }
  return config.amountPaise;
}

export const flexibleDonationRequestSchema = z.object({
  donorName: z.string().trim().min(1),
  phone: optionalText,
  email: optionalText,
  amountPaise: z.number().int().positive().safe(),
  purpose: optionalText,
  dedicationMessage: optionalText,
}).strict();

/**
 * Validate flexible amount against explicit PFA-approved server configuration.
 * Currency is deliberately not accepted from the client; v4 schema is INR-only.
 */
export function validateFlexibleDonationAmount(amountPaise, config) {
  if (!config || !Number.isSafeInteger(config.minimumPaise)
      || !Number.isSafeInteger(config.maximumPaise)
      || !Number.isSafeInteger(config.incrementPaise)
      || config.minimumPaise <= 0
      || config.maximumPaise < config.minimumPaise
      || config.incrementPaise <= 0) {
    return { ok: false, reason: "policy_not_configured" };
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < config.minimumPaise
      || amountPaise > config.maximumPaise
      || (amountPaise - config.minimumPaise) % config.incrementPaise !== 0) {
    return { ok: false, reason: "amount_out_of_policy" };
  }
  return { ok: true, amountPaise, currency: "INR" };
}
