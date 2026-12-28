/**
 * Minimal Razorpay Orders API adapter.
 * Credentials are supplied at runtime and are never logged or persisted here.
 */
export function createRazorpayProvider({ keyId, keySecret, fetchImpl = fetch }) {
  if (typeof keyId !== "string" || !keyId || typeof keySecret !== "string" || !keySecret) {
    throw new TypeError("Razorpay API credentials are required.");
  }

  async function request(path, { method = "GET", body } = {}) {
    const authorization = Buffer.from(keyId + ":" + keySecret).toString("base64");
    const response = await fetchImpl("https://api.razorpay.com/v1" + path, {
      method,
      headers: {
        Authorization: "Basic " + authorization,
        "Content-Type": "application/json",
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
    async getOrdersByReceipt(receipt) {
      if (typeof receipt !== "string" || receipt.length < 1 || receipt.length > 40) {
        throw new TypeError("Invalid Razorpay receipt.");
      }
      const params = new URLSearchParams({ receipt, count: "100", skip: "0" });
      const result = await request("/orders?" + params.toString());
      if (!Array.isArray(result.items) || !Number.isInteger(result.count)) {
        throw new Error("Razorpay returned an unexpected order collection.");
      }
      // This first page is sufficient only when it is complete. Never treat a
      // truncated page as a unique match; caller must keep the attempt blocked.
      if (result.count > result.items.length) {
        return { items: result.items, incomplete: true, count: result.count };
      }
      return { items: result.items, incomplete: false, count: result.count };
    },
  });
}
