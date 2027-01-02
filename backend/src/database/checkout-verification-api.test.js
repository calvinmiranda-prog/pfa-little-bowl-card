import test from "node:test";
import assert from "node:assert/strict";
import { createCheckoutVerificationDatabaseApi } from "./checkout-verification-api.js";

const ID = "11111111-1111-4111-8111-111111111111";

test("checkout verification adapter calls only the allowlisted function", async () => {
  let call;
  const api = createCheckoutVerificationDatabaseApi({
    pool: {
      async query(sql, params) {
        call = { sql, params };
        return {
          rowCount: 1,
          rows: [{ result: {
            found: true,
            orderId: "order_verified123",
            amountPaise: 25000,
            currency: "INR",
            status: "pending",
          } }],
        };
      },
    },
  });
  const record = await api.getCheckoutVerificationRecord(ID);
  assert.deepEqual(record, {
    orderId: "order_verified123",
    amountPaise: 25000,
    currency: "INR",
    status: "pending",
  });
  assert.match(call.sql, /private\.pfa_get_razorpay_checkout_verification/);
  assert.deepEqual(call.params, [ID]);
  assert.doesNotMatch(call.sql, /public\.payment_transactions/);
});

test("checkout verification adapter returns null for an absent payment", async () => {
  const api = createCheckoutVerificationDatabaseApi({
    pool: { async query() { return { rowCount: 1, rows: [{ result: { found: false } }] }; } },
  });
  assert.equal(await api.getCheckoutVerificationRecord(ID), null);
});

test("checkout verification adapter rejects malformed identifiers and unsafe function output", async () => {
  let called = false;
  const api = createCheckoutVerificationDatabaseApi({
    pool: { async query() { called = true; return { rowCount: 1, rows: [{ result: { found: true } }] }; } },
  });
  await assert.rejects(api.getCheckoutVerificationRecord("not-a-uuid"), TypeError);
  assert.equal(called, false);
  await assert.rejects(api.getCheckoutVerificationRecord(ID), /incomplete payment data/);
});
