import test from "node:test";
import assert from "node:assert/strict";
import { hashIdempotencyKey, decideOrderAttempt } from "./idempotency.js";

const request = {
  requestType: "sponsor_day",
  requestId: "11111111-1111-4111-8111-111111111111",
  amountPaise: 250000,
  currency: "INR",
};
const attempt = (overrides = {}) => ({
  id: "attempt-1",
  request_type: "sponsor_day",
  request_id: request.requestId,
  amount_paise: "250000",
  currency: "INR",
  state: "created",
  provider_order_id: "order_test_1",
  ...overrides,
});

test("idempotency key validation rejects missing, short and unsafe values", () => {
  assert.throws(() => hashIdempotencyKey(undefined), /Idempotency-Key/);
  assert.throws(() => hashIdempotencyKey("too-short"), /Idempotency-Key/);
  assert.throws(() => hashIdempotencyKey("x".repeat(32) + "."), /Idempotency-Key/);
});

test("idempotency key is stored as a stable SHA-256 digest, not raw text", () => {
  const key = "A".repeat(43);
  const first = hashIdempotencyKey(key);
  const second = hashIdempotencyKey(key);
  assert.equal(first.length, 32);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, hashIdempotencyKey("B".repeat(43)));
});

test("same key and same request reuses the exact existing provider order", () => {
  assert.deepEqual(
    decideOrderAttempt({ sameKeyAttempt: attempt(), activeAttempt: attempt(), request }),
    { action: "reuse_order", attemptId: "attempt-1", orderId: "order_test_1" },
  );
});

test("same key cannot be replayed for a different request or amount", () => {
  const wrongRequest = { ...request, amountPaise: 300000 };
  assert.deepEqual(
    decideOrderAttempt({ sameKeyAttempt: attempt(), activeAttempt: null, request: wrongRequest }),
    { action: "conflict", reason: "idempotency_key_reused_for_different_request" },
  );
  const otherDonorRequest = { ...request, requestId: "22222222-2222-4222-8222-222222222222" };
  assert.equal(decideOrderAttempt({ sameKeyAttempt: attempt(), activeAttempt: null, request: otherDonorRequest }).action, "conflict");
});

test("creating and reconciliation-required attempts never start another order", () => {
  for (const state of ["creating", "reconciliation_required"]) {
    assert.equal(
      decideOrderAttempt({ sameKeyAttempt: attempt({ state }), activeAttempt: null, request }).action,
      "reconcile_or_wait",
    );
  }
});

test("a different key cannot create a parallel active order for the same request", () => {
  const active = attempt({ id: "active-attempt", state: "created" });
  const result = decideOrderAttempt({ sameKeyAttempt: null, activeAttempt: active, request });
  assert.equal(result.action, "conflict");
  assert.equal(result.reason, "another_active_attempt_exists");
});

test("completed and confirmed-failed attempts remain terminal for the same key", () => {
  assert.equal(decideOrderAttempt({ sameKeyAttempt: attempt({ state: "completed" }), activeAttempt: null, request }).action, "already_completed");
  assert.equal(decideOrderAttempt({ sameKeyAttempt: attempt({ state: "failed_confirmed" }), activeAttempt: null, request }).action, "terminal_attempt");
});

test("a new key may claim a new attempt only when no active attempt exists", () => {
  assert.deepEqual(
    decideOrderAttempt({ sameKeyAttempt: null, activeAttempt: null, request }),
    { action: "claim_new_attempt" },
  );
  assert.deepEqual(
    decideOrderAttempt({ sameKeyAttempt: null, activeAttempt: attempt({ state: "failed_confirmed" }), request }),
    { action: "claim_new_attempt" },
  );
});
