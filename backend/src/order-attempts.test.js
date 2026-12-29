import test from "node:test";
import assert from "node:assert/strict";
import { claimOrderAttempt } from "./order-attempts.js";

function fakePool(responses) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      const match = responses.find((entry) => entry.when(sql));
      if (match) return structuredClone(match.result);
      return { rowCount: 0, rows: [] };
    },
    release() { calls.push({ sql: "RELEASE" }); },
  };
  return { pool: { async connect() { return client; } }, calls };
}

const validKey = "K".repeat(43);
const requestId = "11111111-1111-4111-8111-111111111111";

test("invalid idempotency key is rejected before opening a database connection", async () => {
  let connected = false;
  const result = await claimOrderAttempt({
    pool: { async connect() { connected = true; throw new Error("must not connect"); } },
    requestType: "sponsor_day",
    requestId,
    idempotencyKey: "bad",
  });
  assert.deepEqual(result, { action: "invalid_idempotency_key" });
  assert.equal(connected, false);
});

test("claim locks the request, creates ledger and attempt, then commits", async () => {
  const { pool, calls } = fakePool([
    { when: (sql) => sql.includes("FROM public.sponsor_day_requests"), result: {
      rowCount: 1, rows: [{ id: requestId, amount_paise: "250000", currency: "INR" }],
    } },
    { when: (sql) => sql.includes("FROM public.payment_order_attempts") && sql.includes("idempotency_key_hash"), result: { rowCount: 0, rows: [] } },
    { when: (sql) => sql.includes("FROM public.payment_order_attempts") && sql.includes("state IN"), result: { rowCount: 0, rows: [] } },
    { when: (sql) => sql.includes("INSERT INTO public.payment_transactions"), result: { rowCount: 1, rows: [{ id: "22222222-2222-4222-8222-222222222222" }] } },
    { when: (sql) => sql.includes("INSERT INTO public.payment_order_attempts"), result: { rowCount: 1, rows: [{ id: "attempt-1", provider_receipt: "pfa_testreceipt", state: "creating" }] } },
  ]);

  const result = await claimOrderAttempt({ pool, requestType: "sponsor_day", requestId, idempotencyKey: validKey, minimumOnlineAmountPaise: 10000 });
  assert.equal(result.action, "claimed");
  assert.equal(result.attemptId, "attempt-1");
  assert.equal(result.paymentTransactionId, "22222222-2222-4222-8222-222222222222");
  assert.equal(result.receipt, "pfa_testreceipt");
  assert.ok(calls.some((call) => call.sql === "BEGIN"));
  assert.ok(calls.some((call) => call.sql === "COMMIT"));
  assert.equal(calls.at(-1).sql, "RELEASE");
  assert.ok(calls.find((call) => call.sql.includes("idempotency_key_hash")).params[0] instanceof Buffer);
});

test("same idempotency key for a different request is committed as a conflict without inserting", async () => {
  const { pool, calls } = fakePool([
    { when: (sql) => sql.includes("FROM public.sponsor_day_requests"), result: {
      rowCount: 1, rows: [{ id: requestId, amount_paise: "250000", currency: "INR" }],
    } },
    { when: (sql) => sql.includes("idempotency_key_hash"), result: { rowCount: 1, rows: [{
      id: "attempt-existing", request_type: "sponsor_day", request_id: "33333333-3333-4333-8333-333333333333",
      amount_paise: "250000", currency: "INR", state: "created", provider_order_id: "order_existing",
      payment_transaction_id: "44444444-4444-4444-8444-444444444444",
    }] } },
    { when: (sql) => sql.includes("state IN"), result: { rowCount: 0, rows: [] } },
  ]);
  const result = await claimOrderAttempt({ pool, requestType: "sponsor_day", requestId, idempotencyKey: validKey, minimumOnlineAmountPaise: 10000 });
  assert.equal(result.action, "conflict");
  assert.equal(result.reason, "idempotency_key_reused_for_different_request");
  assert.equal(calls.some((call) => call.sql.includes("INSERT INTO public.payment_transactions")), false);
  assert.ok(calls.some((call) => call.sql === "COMMIT"));
});

test("missing donation request rolls back without creating an attempt", async () => {
  const { pool, calls } = fakePool([
    { when: (sql) => sql.includes("FROM public.sponsor_day_requests"), result: { rowCount: 0, rows: [] } },
  ]);
  const result = await claimOrderAttempt({ pool, requestType: "sponsor_day", requestId, idempotencyKey: validKey, minimumOnlineAmountPaise: 10000 });
  assert.deepEqual(result, { action: "not_found" });
  assert.ok(calls.some((call) => call.sql === "ROLLBACK"));
  assert.equal(calls.some((call) => call.sql.includes("INSERT INTO")), false);
});

test("gateway minimum defaults to one rupee without a PFA amount cap", async () => {
  const { pool, calls } = fakePool([
    { when: (sql) => sql.includes("FROM public.sponsor_day_requests"), result: {
      rowCount: 1, rows: [{ id: requestId, amount_paise: "99", currency: "INR" }],
    } },
  ]);
  const result = await claimOrderAttempt({ pool, requestType: "sponsor_day", requestId, idempotencyKey: validKey });
  assert.deepEqual(result, { action: "ineligible_amount" });
  assert.ok(calls.some((call) => call.sql === "ROLLBACK"));
});

test("configured online minimum is applied from server policy", async () => {
  let connected = false;
  const calls = [];
  const pool = { async connect() {
    connected = true;
    return {
      async query(sql) {
        calls.push(sql);
        if (sql.includes("FROM public.sponsor_day_requests")) {
          return { rowCount: 1, rows: [{ id: requestId, amount_paise: "250000", currency: "INR" }] };
        }
        return { rowCount: 0, rows: [] };
      },
      release() {},
    };
  } };
  const result = await claimOrderAttempt({
    pool, requestType: "sponsor_day", requestId, idempotencyKey: validKey,
    minimumOnlineAmountPaise: 500000,
  });
  assert.deepEqual(result, { action: "ineligible_amount" });
  assert.equal(connected, true);
  assert.ok(calls.includes("ROLLBACK"));
});
