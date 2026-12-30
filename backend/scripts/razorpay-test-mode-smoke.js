import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createRazorpayProvider } from "../src/razorpay-provider.js";

// Trim surrounding whitespace/newlines introduced when copying credentials.
// Credential values are never logged.
const keyId = process.env.RAZORPAY_TEST_KEY_ID?.trim();
const keySecret = process.env.RAZORPAY_TEST_KEY_SECRET?.trim();

if (typeof keyId !== "string" || !keyId.startsWith("rzp_test_")
    || typeof keySecret !== "string" || keySecret.length < 8) {
  throw new Error("Razorpay Test Mode credentials are missing or the key ID is not a test key.");
}

const provider = createRazorpayProvider({ keyId, keySecret });
const runId = randomUUID();
const receipt = "pfa_ci_" + Date.now().toString(36) + "_" + runId.replaceAll("-", "").slice(0, 12);
const notes = {
  pfa_environment: "ci_test",
  pfa_smoke_run_id: runId,
  pfa_purpose: "provider_order_receipt_recovery_test",
};

const created = await provider.createOrder({
  amount: 100,
  currency: "INR",
  receipt,
  notes,
});

if (!created?.id || created.receipt !== receipt
    || created.amount !== 100 || created.currency !== "INR"
    || created.status !== "created") {
  throw new Error("Razorpay Test Mode did not return the expected created order.");
}

// Razorpay's order-list index may briefly lag the create response. Retry the
// receipt lookup for a bounded period; never treat an empty early page as proof
// that the order was not created.
let recoveredOrder = null;
for (let attempt = 0; attempt < 8; attempt += 1) {
  const recovered = await provider.getOrdersByReceipt(receipt);
  if (recovered.incomplete === true) {
    throw new Error("Razorpay order lookup was incomplete; recovery cannot be proven.");
  }
  const matches = recovered.items.filter(order =>
    order?.receipt === receipt
    && order?.amount === 100
    && order?.currency === "INR"
    && order?.notes?.pfa_environment === "ci_test"
    && order?.notes?.pfa_smoke_run_id === runId
  );
  if (matches.length === 1 && matches[0].id === created.id) {
    recoveredOrder = matches[0];
    break;
  }
  if (matches.length > 1 || matches.some(order => order.id !== created.id)) {
    throw new Error("Razorpay receipt lookup returned ambiguous test orders.");
  }
  if (attempt < 7) await delay(1_000);
}
if (!recoveredOrder) {
  throw new Error("Razorpay receipt lookup did not recover the created test order after bounded retries.");
}

console.log(JSON.stringify({
  ok: true,
  mode: "Razorpay Test Mode",
  amountPaise: 100,
  currency: "INR",
  orderRecoveredByReceipt: true,
  orderIdSuffix: created.id.slice(-6),
}));
