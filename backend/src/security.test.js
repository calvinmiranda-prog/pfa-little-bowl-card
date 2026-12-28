import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyCheckoutSignature, verifyWebhookSignature } from "./security.js";

test("checkout signature accepts exact order/payment pair", () => {
  const secret = "test_secret";
  const orderId = "order_test123";
  const paymentId = "pay_test123";
  const signature = createHmac("sha256", secret).update(orderId + "|" + paymentId).digest("hex");
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature, secret }), true);
  assert.equal(verifyCheckoutSignature({ orderId: "order_other", paymentId, signature, secret }), false);
});
test("webhook signature checks the exact raw request bytes", () => {
  const secret = "webhook_secret";
  const raw = Buffer.from('{"event":"order.paid"}');
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyWebhookSignature(raw, signature, secret), true);
  assert.equal(verifyWebhookSignature(Buffer.from('{"event": "order.paid"}'), signature, secret), false);
});
test("malformed signatures fail closed", () => {
  assert.equal(verifyCheckoutSignature({ orderId:"x", paymentId:"y", signature:"bad", secret:"z" }), false);
  assert.equal(verifyWebhookSignature(Buffer.from("{}"), "bad", "z"), false);
});
