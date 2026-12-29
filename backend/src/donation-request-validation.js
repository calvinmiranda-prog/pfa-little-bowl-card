import { z } from "zod";

const isoDate = z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a real calendar date in YYYY-MM-DD format.");

const optionalText = z.string().trim().optional();

export const sponsorDayRequestSchema = z.object({
  sponsorshipDate: isoDate,
  donorName: z.string().trim().min(1),
  amountPaise: z.number().int().min(100).safe(),
  phone: optionalText,
  email: optionalText,
  dedicationCategory: z.enum(["memorial", "birthday", "anniversary", "general"]),
  dedicationMessage: optionalText,
}).strict();

/** Donor-entered amount, with Razorpay's ₹1 minimum. */
export function resolveSponsorDayAmount(amountPaise) {
  return Number.isSafeInteger(amountPaise) && amountPaise >= 100 ? amountPaise : null;
}

export const flexibleDonationRequestSchema = z.object({
  donorName: z.string().trim().min(1),
  phone: optionalText,
  email: optionalText,
  amountPaise: z.number().int().positive().safe(),
  purpose: optionalText,
  dedicationMessage: optionalText,
}).strict();

/** No PFA upper bound or increment is imposed; gateway minimum is ₹1. */
export function validateFlexibleDonationAmount(amountPaise) {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) {
    return { ok: false, reason: "amount_below_gateway_minimum" };
  }
  return { ok: true, amountPaise, currency: "INR" };
}
