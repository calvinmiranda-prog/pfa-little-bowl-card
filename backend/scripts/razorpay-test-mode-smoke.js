import { randomUUID } from "node:crypto";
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
  pfa_purpose: "provider_order_direct_retrieval_test",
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

// Retrieve the exact resource by the ID returned from the create response.
// Validate the receipt and metadata as well, so a different order cannot pass.
const recoveredOrder = await provider.getOrder(created.id);
if (recoveredOrder?.id !== created.id
    || recoveredOrder?.receipt !== receipt
    || recoveredOrder?.amount !== 100
    || recoveredOrder?.currency !== "INR"
    || recoveredOrder?.status !== "created"
    || recoveredOrder?.notes?.pfa_environment !== "ci_test"
    || recoveredOrder?.notes?.pfa_smoke_run_id !== runId) {
  throw new Error("Razorpay direct order retrieval did not match the created test order.");
}

console.log(JSON.stringify({
  ok: true,
  mode: "Razorpay Test Mode",
  amountPaise: 100,
  currency: "INR",
  orderRecoveredByIdAndReceipt: true,
  orderIdSuffix: created.id.slice(-6),
}));