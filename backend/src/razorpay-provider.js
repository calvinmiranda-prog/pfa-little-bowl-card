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
      // A full final page means there may be more matches. Do not claim the
      // receipt lookup is exhaustive after the bounded recovery scan.
      return { items, incomplete: true, count: items.length };
    },
  });
}
