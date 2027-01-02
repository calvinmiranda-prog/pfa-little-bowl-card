import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { decodeRefundCapability, hashRefundCapability } from "./refund-capability.js";

test("accepts exactly 32 random bytes encoded as canonical unpadded base64url", () => {
  const bytes = randomBytes(32);
  const token = bytes.toString("base64url");
  assert.equal(decodeRefundCapability(token).toString("hex"), bytes.toString("hex"));
  assert.equal(hashRefundCapability(token), createHash("sha256").update(bytes).digest("hex"));
});

test("rejects malformed, noncanonical and wrong-length refund capabilities", () => {
  for (const token of [
    "", "A".repeat(42), "A".repeat(44), "A".repeat(42) + "B",
    "A".repeat(42) + "=", "A".repeat(42) + "+",
    null, undefined, 123,
  ]) {
    assert.equal(decodeRefundCapability(token), null);
    assert.equal(hashRefundCapability(token), null);
  }
});

test("hashing never returns the bearer capability", () => {
  const token = Buffer.alloc(32, 7).toString("base64url");
  const digest = hashRefundCapability(token);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.notEqual(digest, token);
});
