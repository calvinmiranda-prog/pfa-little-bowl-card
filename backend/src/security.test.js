import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyCheckoutSignature, verifyWebhookSignature, canTransitionPaymentToVerifiedPaid, isAllowedBrowserOrigin } from "./security.js";

test("checkout signature accepts exact order/payment pair", () => {
  const secret = "test_secret";
  const orderId = "order_test123";
  const paymentId = "pay_test123";
  const signature = createHmac("sha256", secret).update(orderId + "|" + paymentId).digest("hex");
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature, secret }), true);
  assert.equal(verifyCheckoutSignature({ orderId: "order_other", paymentId, signature, secret }), false);
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature: signature.toUpperCase(), secret }), true);
  assert.equal(verifyCheckoutSignature({ orderId, paymentId, signature: signature + "zz", secret }), false);
});

test("webhook signature checks the exact raw request bytes", () => {
  const secret = "webhook_secret";
  const raw = Buffer.from('{"event":"order.paid"}');
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyWebhookSignature(raw, signature, secret), true);
  assert.equal(verifyWebhookSignature(raw, signature + "zz", secret), false);
  assert.equal(verifyWebhookSignature(raw, " " + signature, secret), false);
  assert.equal(verifyWebhookSignature(Buffer.from('{"event": "order.paid"}'), signature, secret), false);
});

test("malformed signatures fail closed", () => {
  assert.equal(verifyCheckoutSignature({ orderId:"x", paymentId:"y", signature:"bad", secret:"z" }), false);
  assert.equal(verifyCheckoutSignature({ orderId:"x", paymentId:"y", signature:"a".repeat(64), secret:"z" }), false);
  assert.equal(verifyWebhookSignature(Buffer.from("{}"), "bad", "z"), false);
  assert.equal(verifyWebhookSignature("{}", "a".repeat(64), "z"), false);
});

test("only allowed payment states can transition to verified_paid", () => {
  for (const status of ["created", "pending", "verification_required"]) {
    assert.equal(canTransitionPaymentToVerifiedPaid(status), true);
  }
  for (const status of ["verified_paid", "failed", "refunded", "unknown", null]) {
    assert.equal(canTransitionPaymentToVerifiedPaid(status), false);
  }
});

test("browser origin allowlist matches only the configured site origin", () => {
  const site = "https://littlebowl.pfa.sunfleurs.com/donate";
  assert.equal(isAllowedBrowserOrigin("https://littlebowl.pfa.sunfleurs.com", site), true);
  assert.equal(isAllowedBrowserOrigin("https://littlebowl.pfa.sunfleurs.com.evil.example", site), false);
  assert.equal(isAllowedBrowserOrigin("https://evil.example", site), false);
  assert.equal(isAllowedBrowserOrigin("http://littlebowl.pfa.sunfleurs.com", site), false);
  assert.equal(isAllowedBrowserOrigin(undefined, site), false);
  assert.equal(isAllowedBrowserOrigin("null", "file:///tmp/index.html"), false);
  assert.equal(isAllowedBrowserOrigin("https://littlebowl.pfa.sunfleurs.com", "not a URL"), false);
});
