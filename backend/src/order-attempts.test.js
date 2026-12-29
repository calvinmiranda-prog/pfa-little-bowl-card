import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { claimOrderAttempt } from "./order-attempts.js";
import { createOrderClaimDatabaseApi } from "./database/order-claim-api.js";

const requestId = "11111111-1111-4111-8111-111111111111";
const key = "K".repeat(43);

test("invalid key and policy are rejected before database adapter invocation", async () => {
  let calls = 0;
  const databaseApi = { async claimRazorpayOrderAttempt() { calls += 1; return {}; } };
  assert.deepEqual(await claimOrderAttempt({
    databaseApi, requestType: "sponsor_day", requestId, idempotencyKey: "bad",
  }), { action: "invalid_idempotency_key" });
  assert.deepEqual(await claimOrderAttempt({
    databaseApi, requestType: "sponsor_day", requestId, idempotencyKey: key,
    minimumOnlineAmountPaise: 99,
  }), { action: "payment_policy_not_configured" });
  assert.equal(calls, 0);
});

test("claim delegates one hashed idempotency key and server minimum to database function", async () => {
  let captured;
  const expected = {
    action: "claimed", attemptId: "attempt-1", requestType: "sponsor_day",
    requestId, paymentTransactionId: "22222222-2222-4222-8222-222222222222",
    receipt: "pfa_receipt", amountPaise: 250000, currency: "INR", state: "creating",
  };
  const databaseApi = {
    async claimRazorpayOrderAttempt(args) { captured = args; return expected; },
  };
  const result = await claimOrderAttempt({
    databaseApi, requestType: "sponsor_day", requestId, idempotencyKey: key,
    minimumOnlineAmountPaise: 100,
  });
  assert.deepEqual(result, expected);
  assert.equal(captured.requestType, "sponsor_day");
  assert.equal(captured.requestId, requestId);
  assert.deepEqual(captured.idempotencyKeyHash, createHash("sha256").update(key).digest());
  assert.equal(captured.minimumOnlineAmountPaise, 100);
});

test("database adapter calls only the named atomic order-claim function", async () => {
  let captured;
  const api = createOrderClaimDatabaseApi({
    pool: { async query(sql, params) {
      captured = { sql, params };
      return { rowCount: 1, rows: [{ result: { action: "not_found" } }] };
    } },
  });
  const hash = Buffer.alloc(32, 7);
  const result = await api.claimRazorpayOrderAttempt({
    requestType: "flexible_donation", requestId,
    idempotencyKeyHash: hash, minimumOnlineAmountPaise: 100,
  });
  assert.deepEqual(result, { action: "not_found" });
  assert.match(captured.sql, /^SELECT private\.pfa_claim_razorpay_order_attempt/);
  assert.deepEqual(captured.params, ["flexible_donation", requestId, hash, 100]);
});

test("malformed adapter arguments are rejected before SQL", async () => {
  let calls = 0;
  const api = createOrderClaimDatabaseApi({
    pool: { async query() { calls += 1; return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.claimRazorpayOrderAttempt({
    requestType: "unknown", requestId,
    idempotencyKeyHash: Buffer.alloc(32), minimumOnlineAmountPaise: 100,
  }), /invalid order-claim arguments/i);
  assert.equal(calls, 0);
});

test("unknown database actions and incomplete claimed results fail closed", async () => {
  const unknown = { async claimRazorpayOrderAttempt() { return { action: "execute_arbitrary_sql" }; } };
  await assert.rejects(claimOrderAttempt({
    databaseApi: unknown, requestType: "sponsor_day", requestId, idempotencyKey: key,
  }), /unsupported action/i);
  const incomplete = { async claimRazorpayOrderAttempt() { return { action: "claimed", attemptId: "x" }; } };
  await assert.rejects(claimOrderAttempt({
    databaseApi: incomplete, requestType: "sponsor_day", requestId, idempotencyKey: key,
  }), /omitted required result fields/i);
});
