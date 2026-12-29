import { createHash } from "node:crypto";

const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;

export function decodeRefundCapability(value) {
  if (typeof value !== "string" || !BASE64URL_32_BYTES.test(value)) return null;
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== 32 || decoded.toString("base64url") !== value) return null;
  return decoded;
}

export function hashRefundCapability(value) {
  const decoded = decodeRefundCapability(value);
  if (!decoded) return null;
  return createHash("sha256").update(decoded).digest("hex");
}
