import test from "node:test";
import assert from "node:assert/strict";
import { createPublicPaymentDatabaseApi } from "./public-payment-api.js";

test("public adapter exposes only fixed donation and refund database functions", async () => {
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("pfa_create_public_donation_request")) {
        return { rowCount: 1, rows: [{ request_id: "11111111-1111-4111-8111-111111111111" }] };
      }
      return { rowCount: 1, rows: [{ created_now: true }] };
    },
  };
  const api = createPublicPaymentDatabaseApi({ pool });
  assert.deepEqual(Object.keys(api).sort(), ["createDonationRequest", "requestFullRefund"]);
  assert.equal(await api.createDonationRequest({ requestType: "sponsor_day" }), "11111111-1111-4111-8111-111111111111");
  const refund = await api.requestFullRefund({
    capabilityHash: "a".repeat(64),
    idempotencyHash: "b".repeat(64),
  });
  assert.equal(refund.rows[0].created_now, true);
  assert.match(calls[0].sql, /^SELECT private\\.pfa_create_public_donation_request/);
  assert.match(calls[1].sql, /^SELECT created_now FROM private\\.pfa_request_full_refund_by_capability/);
});

test("public adapter rejects malformed refund hashes before database access", async () => {
  let calls = 0;
  const api = createPublicPaymentDatabaseApi({
    pool: { async query() { calls += 1; return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(
    api.requestFullRefund({ capabilityHash: "not-a-hash", idempotencyHash: "b".repeat(64) }),
    /hashed refund capability and idempotency key are required/i,
  );
  assert.equal(calls, 0);
});

test("donation adapter fails closed when the database function returns no request ID", async () => {
  const api = createPublicPaymentDatabaseApi({
    pool: { async query() { return { rowCount: 0, rows: [] }; } },
  });
  await assert.rejects(api.createDonationRequest({ requestType: "sponsor_day" }), /returned no identifier/i);
});
