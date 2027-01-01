import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

async function requestReady(app) {
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/ready`);
    const body = await response.json();
    return { status: response.status, body };
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const config = {
  DATABASE_URL: "postgres://public-api.test.invalid/pfa",
  WEBHOOK_DATABASE_URL: "postgres://webhook.test.invalid/pfa",
  RAZORPAY_KEY_ID: "test_key",
  RAZORPAY_KEY_SECRET: "test_secret",
  RAZORPAY_WEBHOOK_SECRET: "test_webhook_secret",
  PUBLIC_SITE_ORIGIN: "https://littlebowl.pfa.sunfleurs.com",
};

test("readiness is unavailable when runtime configuration is absent", async () => {
  const response = await requestReady(createApp());
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { ok: false, ready: false });
});

test("readiness succeeds only after the database responds", async () => {
  const pool = { query: async sql => {
    assert.equal(sql, "SELECT 1");
    return { rows: [{ "?column?": 1 }] };
  } };
  const response = await requestReady(createApp({ config, pool, webhookPool: pool }));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true, ready: true });
});

test("readiness fails closed when the database is unavailable", async () => {
  const pool = { query: async () => { throw new Error("database unavailable"); } };
  const response = await requestReady(createApp({ config, pool, webhookPool: pool }));
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { ok: false, ready: false });
});

test("readiness fails closed when the isolated webhook database is unavailable", async () => {
  const pool = { query: async () => ({ rows: [{ "?column?": 1 }] }) };
  const webhookPool = { query: async () => { throw new Error("webhook database unavailable"); } };
  const response = await requestReady(createApp({ config, pool, webhookPool }));
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { ok: false, ready: false });
});
