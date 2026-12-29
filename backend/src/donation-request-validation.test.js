import test from "node:test";
import assert from "node:assert/strict";
import {
  sponsorDayRequestSchema,
  resolveSponsorDayAmount,
  flexibleDonationRequestSchema,
  validateFlexibleDonationAmount,
} from "./donation-request-validation.js";

test("sponsor-day request accepts schema fields and rejects client price fields", () => {
  const parsed = sponsorDayRequestSchema.safeParse({
    sponsorshipDate: "2027-01-15",
    donorName: "A Donor",
    dedicationCategory: "birthday",
    amountPaise: 400000,
  });
  assert.equal(parsed.success, true);
  const withClientPrice = sponsorDayRequestSchema.safeParse({
    sponsorshipDate: "2027-01-15",
    donorName: "A Donor",
    dedicationCategory: "birthday",
    amountPaise: 400000,
  });
  assert.equal(withClientPrice.success, false);
});

test("sponsor-day date must be a real ISO calendar date", () => {
  assert.equal(sponsorDayRequestSchema.safeParse({
    sponsorshipDate: "2027-02-30",
    donorName: "A Donor",
    dedicationCategory: "general",
  }).success, false);
});

test("sponsor-day amount remains disabled until a valid server policy is supplied", () => {
  assert.equal(resolveSponsorDayAmount(undefined), null);
  assert.equal(resolveSponsorDayAmount(99), null);
  assert.equal(resolveSponsorDayAmount(400000), 400000);
});

test("flexible request accepts an amount but rejects unknown/client currency fields", () => {
  assert.equal(flexibleDonationRequestSchema.safeParse({
    donorName: "A Donor",
    amountPaise: 25000,
  }).success, true);
  assert.equal(flexibleDonationRequestSchema.safeParse({
    donorName: "A Donor",
    amountPaise: 25000,
    currency: "USD",
  }).success, false);
});

test("flexible donation amount has only the Razorpay minimum and no PFA cap", () => {
  assert.deepEqual(validateFlexibleDonationAmount(99), {
    ok: false, reason: "amount_below_gateway_minimum",
  });
  assert.deepEqual(validateFlexibleDonationAmount(25000), {
    ok: true, amountPaise: 25000, currency: "INR",
  });
  assert.deepEqual(validateFlexibleDonationAmount(1000000000000), {
    ok: true, amountPaise: 1000000000000, currency: "INR",
  });
});
