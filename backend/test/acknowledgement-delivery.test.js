import test from "node:test";
import assert from "node:assert/strict";
import { processAcknowledgementOutbox } from "../src/acknowledgement-delivery.js";

function makePool(rows) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      if (String(sql).startsWith("SELECT o.id AS outbox_id")) return { rows, rowCount: rows.length };
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ release: true }); },
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, params) { calls.push({ sql: String(sql), params }); return { rows: [], rowCount: 1 }; },
  };
}

test("delivery worker sends claimed item with stable provider idempotency key and no PII in result", async () => {
  const pool = makePool([{
    outbox_id: "outbox-1", acknowledgement_id: "ack-1", channel: "email",
    attempt_count: 0, acknowledgement_number: "PFA-LB-2026-00000001",
    email: "donor@example.invalid", phone: null,
  }]);
  const sent = [];
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async input => { sent.push(input); },
  });
  assert.equal(result.claimed, 1);
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "sent" }]);
  assert.equal(sent[0].recipient, "donor@example.invalid");
  assert.equal(sent[0].idempotencyKey, "pfa-ack-ack-1-email");
  assert.equal(JSON.stringify(result).includes("donor@example.invalid"), false);
  assert.ok(pool.calls.some(call => String(call.sql).includes("SKIP LOCKED")));
  assert.ok(pool.calls.some(call => String(call.sql).includes("attempt_count >= $1")
    && call.params?.[0] === 8 && String(call.sql).includes("status='manual_review'")));
  assert.ok(pool.calls.some(call => String(call.sql).includes("status='sent'")));
});

test("delivery failure schedules bounded retry without exposing provider error text", async () => {
  const pool = makePool([{
    outbox_id: "outbox-2", acknowledgement_id: "ack-2", channel: "whatsapp",
    attempt_count: 2, acknowledgement_number: "PFA-LB-2026-00000002",
    email: null, phone: "+910000000000",
  }]);
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async () => { const error = new Error("private provider payload"); error.code = "TEMP_UNAVAILABLE"; throw error; },
    now: () => new Date("2026-12-29T00:00:00Z"),
  });
  assert.deepEqual(result.results, [{ outboxId: "outbox-2", status: "retry_scheduled" }]);
  const update = pool.calls.find(call => String(call.sql).includes("status=$2"));
  assert.equal(update.params[1], "failed");
  assert.equal(update.params[3], "temp_unavailable");
  assert.equal(JSON.stringify(result).includes("private provider payload"), false);
});

test("worker refuses to run without a delivery adapter", async () => {
  const pool = makePool([]);
  await assert.rejects(
    processAcknowledgementOutbox({ pool }),
    /delivery adapter is required/
  );
});
