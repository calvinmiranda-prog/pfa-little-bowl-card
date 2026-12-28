import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyCheckoutSignature({ orderId, paymentId, signature, secret }) {
  if (![orderId, paymentId, secret].every((v) => typeof v === "string" && v.length > 0)
      || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(orderId + "|" + paymentId, "utf8").digest();
  let supplied;
  try { supplied = Buffer.from(signature, "hex"); } catch { return false; }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function verifyWebhookSignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || typeof secret !== "string" || !secret
      || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  let supplied;
  try { supplied = Buffer.from(signature, "hex"); } catch { return false; }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function canTransitionPaymentToVerifiedPaid(status) {
  return ["created", "pending", "verification_required"].includes(status);
}

export function isAllowedBrowserOrigin(requestOrigin, configuredSiteUrl) {
  if (typeof requestOrigin !== "string" || typeof configuredSiteUrl !== "string") return false;
  try {
    const expected = new URL(configuredSiteUrl).origin;
    return expected !== "null" && requestOrigin === expected;
  } catch {
    return false;
  }
}
