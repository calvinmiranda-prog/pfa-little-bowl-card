/**
 * Minimal Razorpay Orders API adapter.
 * Credentials are supplied at runtime and are never logged or persisted here.
 */
export function createRazorpayProvider({ keyId, keySecret, fetchImpl = fetch }) {
  if (typeof keyId !== "string" || !keyId || typeof keySecret !== "string" || !keySecret) {
    throw new TypeError("Razorpay API credentials are required.");
  }

  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    const authorization = Buffer.from(keyId + ":" + keySecret).toString("base64");
    const response = await fetchImpl("https://api.razorpay.com/v1" + path, {
      method,
      headers: {
        Authorization: "Basic " + authorization,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "X-Refund-Idempotency": idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error("Razorpay API request failed.");
      error.status = 502;
      error.providerStatus = response.status;
      error.providerCode = payload?.error?.code ?? "provider_error";
      throw error;
    }
    if (!payload || typeof payload !== "object") {
      throw new Error("Razorpay returned an invalid response.");
    }
    return payload;
  }

  return Object.freeze({
    createOrder(payload) {
      return request("/orders", { method: "POST", body: payload });
    },
    getOrder(orderId) {
      if (typeof orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(orderId)) {
        throw new TypeError("Invalid Razorpay order ID.");
      }
      return request("/orders/" + encodeURIComponent(orderId));
    },
    async getOrdersByReceipt(receipt) {
      if (typeof receipt !== "string" || receipt.length < 1 || receipt.length > 40) {
        throw new TypeError("Invalid Razorpay receipt.");
      }
      const items = [];
      const pageSize = 100;
      const maxPages = 5;
      for (let page = 0; page < maxPages; page += 1) {
        const params = new URLSearchParams({
          receipt,
          count: String(pageSize),
          skip: String(page * pageSize),
        });
        const result = await request("/orders?" + params.toString());
        if (!Array.isArray(result.items) || !Number.isInteger(result.count)
            || result.count !== result.items.length) {
          throw new Error("Razorpay returned an unexpected order collection.");
        }
        items.push(...result.items);
        if (result.items.length < pageSize) {
          return { items, incomplete: false, count: items.length };
        }
      }
      return { items, incomplete: true, count: items.length };
    },
    createRefund(paymentId, { amountPaise, receipt, idempotencyKey }) {
      if (typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
        throw new TypeError("Invalid Razorpay payment ID.");
      }
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
        throw new TypeError("A positive full refund amount in paise is required.");
      }
      if (typeof receipt !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(receipt)) {
        throw new TypeError("Invalid Razorpay refund receipt.");
      }
      if (typeof idempotencyKey !== "string"
          || !/^[A-Za-z0-9_-]{10,128}$/.test(idempotencyKey)) {
        throw new TypeError("Invalid Razorpay refund idempotency key.");
      }
      return request("/payments/" + encodeURIComponent(paymentId) + "/refund", {
        method: "POST",
        body: { amount: amountPaise, receipt },
        idempotencyKey,
      });
    },
    getRefund(paymentId, refundId) {
      if (typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId)
          || typeof refundId !== "string" || !/^rfnd_[A-Za-z0-9]+$/.test(refundId)) {
        throw new TypeError("Invalid Razorpay refund reference.");
      }
      return request("/payments/" + encodeURIComponent(paymentId)
        + "/refunds/" + encodeURIComponent(refundId));
    },
    async getRefunds(paymentId) {
      if (typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) {
        throw new TypeError("Invalid Razorpay payment ID.");
      }
      const items = [];
      const pageSize = 100;
      const maxPages = 5;
      for (let page = 0; page < maxPages; page += 1) {
        const params = new URLSearchParams({
          count: String(pageSize),
          skip: String(page * pageSize),
        });
        const result = await request("/payments/" + encodeURIComponent(paymentId)
          + "/refunds?" + params.toString());
        if (!Array.isArray(result.items) || !Number.isInteger(result.count)
            || result.count !== result.items.length) {
          throw new Error("Razorpay returned an unexpected refund collection.");
        }
        items.push(...result.items);
        if (result.items.length < pageSize) {
          return { items, incomplete: false, count: items.length };
        }
      }
      return { items, incomplete: true, count: items.length };
    },
  });
}