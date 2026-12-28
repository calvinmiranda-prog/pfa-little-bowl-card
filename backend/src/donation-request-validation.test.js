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
  assert.equal(resolveSponsorDayAmount({ amountPaise: 0 }), null);
  assert.equal(resolveSponsorDayAmount({ amountPaise: 400000 }), 400000);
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

test("flexible donation amount requires explicit server min/max policy", () => {
  assert.deepEqual(validateFlexibleDonationAmount(25000, undefined), {
    ok: false, reason: "policy_not_configured",
  });
  const policy = { minimumPaise: 10000, maximumPaise: 1000000, incrementPaise: 5000 };
  assert.deepEqual(validateFlexibleDonationAmount(5000, policy), {
    ok: false, reason: "amount_out_of_policy",
  });
  assert.deepEqual(validateFlexibleDonationAmount(12000, policy), {
    ok: false, reason: "amount_out_of_policy",
  });
  assert.deepEqual(validateFlexibleDonationAmount(25000, policy), {
    ok: true, amountPaise: 25000, currency: "INR",
  });
  assert.deepEqual(validateFlexibleDonationAmount(25000, {
    minimumPaise: 10000, maximumPaise: 1000000,
  }), { ok: false, reason: "policy_not_configured" });
});
