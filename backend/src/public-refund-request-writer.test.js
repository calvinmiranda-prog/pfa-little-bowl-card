import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPublicRefundRequest } from "./public-refund-request-writer.js";

test("public refund writer sends only SHA-256 capability and idempotency hashes to SQL", async () => {
  const capability = Buffer.alloc(32, 9).toString("base64url");
  const key = "33333333-3333-4333-8333-333333333333";
  let query;
  const result = await createPublicRefundRequest({
    pool: { async query(...args) { query = args; return { rowCount: 1, rows: [{ created_now: true }] }; } },
    refundCapability: capability,
    idempotencyKey: key,
  });
  assert.deepEqual(result, { ok: true, createdNow: true });
  assert.equal(query[0], "SELECT created_now FROM private.pfa_request_full_refund_by_capability($1::text, $2::text)");
  assert.deepEqual(query[1], [
    createHash("sha256").update(Buffer.alloc(32, 9)).digest("hex"),
    createHash("sha256").update(key, "utf8").digest("hex"),
  ]);
  assert.equal(JSON.stringify(query).includes(capability), false);
  assert.equal(JSON.stringify(query).includes(key), false);
});

test("public refund writer rejects malformed bearer and idempotency values before database access", async () => {
  let calls = 0;
  const pool = { async query() { calls += 1; return { rowCount: 0, rows: [] }; } };
  assert.deepEqual(await createPublicRefundRequest({
    pool, refundCapability: "bad", idempotencyKey: "33333333-3333-4333-8333-333333333333",
  }), { ok: false, reason: "invalid_public_refund_request" });
  assert.deepEqual(await createPublicRefundRequest({
    pool, refundCapability: Buffer.alloc(32).toString("base64url"), idempotencyKey: "not-a-uuid",
  }), { ok: false, reason: "invalid_public_refund_request" });
  assert.equal(calls, 0);
});

test("public refund writer converts expected non-enumerating SQL failures to a generic result", async () => {
  const result = await createPublicRefundRequest({
    pool: { async query() { const error = new Error("private details"); error.code = "PFA01"; throw error; } },
    refundCapability: Buffer.alloc(32).toString("base64url"),
    idempotencyKey: "33333333-3333-4333-8333-333333333333",
  });
  assert.deepEqual(result, { ok: false, reason: "refund_request_unavailable" });
});
