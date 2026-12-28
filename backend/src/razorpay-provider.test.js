import test from "node:test";
import assert from "node:assert/strict";
import { createRazorpayProvider } from "./razorpay-provider.js";

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return payload; },
  };
}

test("create order sends Basic Auth and exact persisted receipt payload", async () => {
  let request;
  const provider = createRazorpayProvider({
    keyId: "rzp_test_key",
    keySecret: "test_secret",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response(200, { id: "order_test_1", receipt: "pfa_receipt" });
    },
  });
  const payload = { amount: 250000, currency: "INR", receipt: "pfa_receipt", notes: { pfa_request_id: "req-1" } };
  const result = await provider.createOrder(payload);
  assert.equal(result.id, "order_test_1");
  assert.equal(request.url, "https://api.razorpay.com/v1/orders");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Basic " + Buffer.from("rzp_test_key:test_secret").toString("base64"));
  assert.deepEqual(JSON.parse(request.options.body), payload);
});

test("receipt lookup encodes receipt and completes a short page", async () => {
  let url;
  const provider = createRazorpayProvider({
    keyId: "key",
    keySecret: "secret",
    fetchImpl: async (requestedUrl) => {
      url = requestedUrl;
      return response(200, { entity: "collection", count: 1, items: [{ id: "order_1" }] });
    },
  });
  const result = await provider.getOrdersByReceipt("pfa_receipt with spaces");
  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/v1/orders");
  assert.equal(parsed.searchParams.get("receipt"), "pfa_receipt with spaces");
  assert.equal(parsed.searchParams.get("count"), "100");
  assert.equal(result.incomplete, false);
  assert.equal(result.items.length, 1);
});

test("receipt lookup marks a capped full-page scan incomplete", async () => {
  const provider = createRazorpayProvider({
    keyId: "key",
    keySecret: "secret",
    fetchImpl: async () => response(200, { entity: "collection", count: 100, items: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })) }),
  });
  const result = await provider.getOrdersByReceipt("pfa_receipt");
  assert.equal(result.incomplete, true);
});

test("receipt lookup paginates and aggregates results until a short page", async () => {
  const requested = [];
  const provider = createRazorpayProvider({
    keyId: "key",
    keySecret: "secret",
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      requested.push(parsed.searchParams.get("skip"));
      const skip = Number(parsed.searchParams.get("skip"));
      const items = skip === 0
        ? Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))
        : [{ id: "last" }];
      return response(200, { entity: "collection", count: items.length, items });
    },
  });
  const result = await provider.getOrdersByReceipt("pfa_receipt");
  assert.deepEqual(requested, ["0", "100"]);
  assert.equal(result.incomplete, false);
  assert.equal(result.items.length, 101);
});

test("provider errors expose only a generic message and safe code", async () => {
  const provider = createRazorpayProvider({
    keyId: "key",
    keySecret: "secret",
    fetchImpl: async () => response(400, { error: { code: "BAD_REQUEST_ERROR", description: "sensitive provider detail" } }),
  });
  await assert.rejects(provider.createOrder({}), (error) => {
    assert.equal(error.message, "Razorpay API request failed.");
    assert.equal(error.providerCode, "BAD_REQUEST_ERROR");
    assert.equal(error.message.includes("sensitive"), false);
    return true;
  });
});

test("invalid credentials and receipt values are rejected", async () => {
  assert.throws(() => createRazorpayProvider({ keyId: "", keySecret: "x" }), /credentials/);
  const provider = createRazorpayProvider({ keyId: "key", keySecret: "secret" });
  await assert.rejects(provider.getOrdersByReceipt(""), /receipt/);
});
