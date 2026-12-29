import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPublicDonationRequest } from "./public-donation-writer.js";

test("writer passes validated request, privacy evidence and consents to atomic DB function", async () => {
  let call;
  const pool = { async query(...args) {
    call = args;
    return { rowCount: 1, rows: [{ request_id: "d7a2b0b8-bf2c-4a82-a6f8-3a6c4e1c4f16" }] };
  } };
  const result = await createPublicDonationRequest({
    pool, requestType: "sponsor_day", idempotencyKey: "11111111-1111-4111-8111-111111111111",
    submission: {
      ok: true,
      refundCapability: "A".repeat(43),
      request: {
        sponsorshipDate: "2027-01-10", donorName: "Test Donor",
        dedicationCategory: "birthday", amountPaise: 250000, currency: "INR",
        privacyNoticeAccepted: true, refundCapability: "A".repeat(43), policyVersion: "policy-1",
        privacyNoticeVersion: "privacy-1",
        retentionScheduleId: "retention-1", retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
      },
      consentEvents: [{ purpose: "receipt", channel: "email", consented: true, wordingVersion: "receipt-v1", policyVersion: "policy-1" }],
    },
  });
  assert.equal(result.ok, true);
  assert.match(call[0], /private\.pfa_create_public_donation_request/);
  const payload = JSON.parse(call[1][0]);
  assert.equal(payload.idempotencyKey, "11111111-1111-4111-8111-111111111111");
  assert.equal(payload.amountPaise, 250000);
  assert.equal(payload.privacyNoticeAccepted, true);
  assert.equal(payload.refundCapabilityHash, createHash("sha256").update(Buffer.alloc(32)).digest("hex"));
  assert.equal(JSON.stringify(payload).includes("refundCapability"), false);
  assert.equal(payload.consentEvents[0].wordingVersion, "receipt-v1");
});

test("writer refuses unvalidated, non-INR or privacy-unacknowledged payloads", async () => {
  let calls = 0;
  const pool = { async query() { calls++; return { rowCount: 1, rows: [{ request_id: "x" }] }; } };
  const invalid = await createPublicDonationRequest({
    pool, requestType: "flexible_donation", idempotencyKey: "11111111-1111-4111-8111-111111111111",
    submission: { ok: true, refundCapability: "A".repeat(43), request: { amountPaise: 10000, currency: "USD", privacyNoticeAccepted: true, refundCapability: "A".repeat(43), policyVersion: "p", privacyNoticeVersion: "v", retentionScheduleId: "r", retentionEffectiveAt: "2026-12-28T00:00:00.000Z" } },
  });
  assert.equal(invalid.ok, false);
  assert.equal(calls, 0);
});

test("writer rejects missing or malformed idempotency keys before database access", async () => {
  let calls = 0;
  const pool = { async query() { calls++; return { rowCount: 1, rows: [{ request_id: "x" }] }; } };
  const result = await createPublicDonationRequest({
    pool, requestType: "sponsor_day",
    submission: { ok: true, request: { amountPaise: 250000, currency: "INR", privacyNoticeAccepted: true, refundCapability: "A".repeat(43), policyVersion: "p", privacyNoticeVersion: "v", retentionScheduleId: "r", retentionEffectiveAt: "2026-12-28T00:00:00.000Z" } },
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "invalid_idempotency_key");
  assert.equal(calls, 0);
});
