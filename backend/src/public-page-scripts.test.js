import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

test("public donation page inline scripts parse successfully", () => {
  for (const filename of ["index.html", "sponsor-a-day.html"]) {
    const html = readFileSync(resolve(root, filename), "utf8");
    const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0, filename + " should contain its expected inline script");
    scripts.forEach((match, index) => {
      assert.doesNotThrow(() => new Script(match[1], { filename: filename + "#" + index }));
    });
  }
});


test("Sponsor-a-Day reuses the payment-order idempotency key across uncertain retries", () => {
  const html = readFileSync(resolve(root, "sponsor-a-day.html"), "utf8");
  assert.match(html, /let paymentOrderKey = crypto\.randomUUID\(\)/);
  assert.match(html, /"Idempotency-Key": paymentOrderKey/);
  assert.match(html, /paymentOrderKey = crypto\.randomUUID\(\)/);
  assert.doesNotMatch(html, /"Idempotency-Key": crypto\.randomUUID\(\)/);
  assert.match(html, /name="amountRupees" type="number" min="1"/);
  assert.match(html, /amountPaise: Math\.round\(Number\(data\.get\("amountRupees"\)\) \* 100\)/);
  assert.doesNotMatch(html, /am=4000|₹4,000/);
});

test("Sponsor-a-Day checkout stays dormant until an API origin is explicitly configured", () => {
  const html = readFileSync(resolve(root, "sponsor-a-day.html"), "utf8");
  assert.match(html, /<html[^>]*data-payment-api=""/);
  const scriptStart = html.indexOf("const apiBase =");
  const guard = html.indexOf("if (!apiBase) return;", scriptStart);
  const firstFetch = html.indexOf("fetch(apiBase", scriptStart);
  const checkoutLoader = html.indexOf("checkout.js", scriptStart);
  assert.ok(scriptStart >= 0, "payment API configuration must be explicit");
  assert.ok(guard > scriptStart, "blank API origin must exit early");
  assert.ok(firstFetch > guard, "policy fetch must occur only after the guard");
  assert.ok(checkoutLoader > guard, "Razorpay Checkout must load only after the guard");
  assert.doesNotMatch(html, /data-payment-api="https?:/);
});


test("Sponsor-a-Day issues a high-entropy private refund code without placing it in a URL", () => {
  const html = readFileSync(resolve(root, "sponsor-a-day.html"), "utf8");
  assert.match(html, /crypto\.getRandomValues\(bytes\)/);
  assert.match(html, /refundCapability,/);
  assert.match(html, /showRefundCapability\(refundCapability\)/);
  assert.match(html, /navigator\.clipboard\.writeText\(displayedRefundCapability\)/);
  assert.match(html, /Keep this private refund code safe/);
  assert.doesNotMatch(html, /[?&](?:refundCapability|refundCode)=/i);
});
