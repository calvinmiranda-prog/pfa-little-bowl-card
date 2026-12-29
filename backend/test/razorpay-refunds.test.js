import test from "node:test";
import assert from "node:assert/strict";
import { createRazorpayProvider } from "../src/razorpay-provider.js";

function response(payload, ok = true, status = 200) {
  return { ok, status, async json() { return payload; } };
}

test("creates a full refund with the exact persisted idempotency key and receipt", async () => {
  const calls = [];
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response({
        id: "rfnd_123abc", entity: "refund", payment_id: "pay_123abc",
        amount: 25000, currency: "INR", status: "pending",
      });
    },
  });

  const result = await provider.createRefund("pay_123abc", {
    amountPaise: 25000,
    receipt: "pfa_refund_123",
    idempotencyKey: "pfa_refund_key_123",
  });

  assert.equal(result.status, "pending");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.razorpay.com/v1/payments/pay_123abc/refund");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["X-Refund-Idempotency"], "pfa_refund_key_123");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    amount: 25000,
    receipt: "pfa_refund_123",
  });
});

test("fetches a refund by payment and refund IDs", async () => {
  const calls = [];
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response({ id: "rfnd_123abc", payment_id: "pay_123abc", status: "processed" });
    },
  });

  const result = await provider.getRefund("pay_123abc", "rfnd_123abc");
  assert.equal(result.status, "processed");
  assert.equal(calls[0].url,
    "https://api.razorpay.com/v1/payments/pay_123abc/refunds/rfnd_123abc");
  assert.equal(calls[0].options.method, "GET");
});

test("fetches all refunds for a payment with bounded pagination", async () => {
  const calledUrls = [];
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async (url) => {
      calledUrls.push(url);
      return response({ entity: "collection", count: 1, items: [] });
    },
  });
  const result = await provider.getRefunds("pay_123abc");
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.items, []);
  assert.equal(calledUrls[0],
    "https://api.razorpay.com/v1/payments/pay_123abc/refunds?count=100&skip=0");
});

test("marks refund listing incomplete after the bounded page limit", async () => {
  const calledUrls = [];
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async (url) => {
      calledUrls.push(url);
      return response({ entity: "collection", count: 100,
        items: Array.from({ length: 100 }, (_, i) => ({ id: "rfnd_" + i })) });
    },
  });
  const result = await provider.getRefunds("pay_123abc");
  assert.equal(calledUrls.length, 5);
  assert.equal(result.items.length, 500);
  assert.equal(result.incomplete, true);
});

test("rejects invalid refund inputs before making a provider request", async () => {
  let calls = 0;
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async () => { calls += 1; return response({}); },
  });
  assert.throws(() => provider.createRefund("pay_123abc", {
    amountPaise: 0, receipt: "pfa_refund_1", idempotencyKey: "pfa_refund_key_1",
  }), /positive full refund amount/);
  assert.throws(() => provider.createRefund("pay_123abc", {
    amountPaise: 100, receipt: "pfa_refund_1", idempotencyKey: "short",
  }), /idempotency key/);
  assert.throws(() => provider.getRefund("pay_123abc", "bad-id"), /refund reference/);
  assert.equal(calls, 0);
});

test("does not expose provider response details in thrown errors", async () => {
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "secret",
    fetchImpl: async () => response({
      error: { code: "BAD_REQUEST_ERROR", description: "Sensitive provider detail" },
    }, false, 400),
  });
  await assert.rejects(provider.createRefund("pay_123abc", {
    amountPaise: 100, receipt: "pfa_refund_1", idempotencyKey: "pfa_refund_key_1",
  }), (error) => {
    assert.equal(error.message, "Razorpay API request failed.");
    assert.equal(error.providerCode, "BAD_REQUEST_ERROR");
    assert.equal(error.message.includes("Sensitive provider detail"), false);
    return true;
  });
});
