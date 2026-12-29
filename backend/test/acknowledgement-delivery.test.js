import test from "node:test";
import assert from "node:assert/strict";
import { processAcknowledgementOutbox } from "../src/acknowledgement-delivery.js";

function makePool(rows, { currentRecipient, finaliseRowCount = 1 } = {}) {
  const calls = [];
  let claimIndex = 0;
  const client = {
    async query(sql, params) {
      const query = String(sql);
      calls.push({ sql: query, params });
      if (query.startsWith("SELECT o.id AS outbox_id")) return { rows, rowCount: rows.length };
      if (query.includes("RETURNING id, claim_token, attempt_count")) {
        return {
          rows: params[0].map(id => {
            const row = rows.find(item => item.outbox_id === id);
            claimIndex += 1;
            return { id, claim_token: "claim-token-" + claimIndex, attempt_count: Number(row.attempt_count) + 1 };
          }),
          rowCount: params[0].length,
        };
      }
      if (query.startsWith("UPDATE public.acknowledgement_delivery_outbox")) {
        return { rows: [], rowCount: finaliseRowCount };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ release: true }); },
  };
  return {
    calls,
    async connect() { return client; },
    async query(sql, params) {
      const query = String(sql);
      calls.push({ sql: query, params });
      if (query.startsWith("SELECT CASE WHEN o.channel")) {
        return currentRecipient === null
          ? { rows: [], rowCount: 0 }
          : { rows: [{ recipient: currentRecipient ?? rows[0]?.[rows[0]?.channel === "email" ? "email" : "phone"] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
}

test("worker rechecks current consent and recipient immediately before delivery and uses claim token", async () => {
  const pool = makePool([{
    outbox_id: "outbox-1", acknowledgement_id: "ack-1", channel: "email",
    attempt_count: 0, acknowledgement_number: "PFA-LB-2026-00000001",
    email: "donor@example.invalid", phone: null,
  }], { currentRecipient: "updated@example.invalid" });
  const sent = [];
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async input => { sent.push(input); },
  });
  assert.equal(result.claimed, 1);
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "sent" }]);
  assert.equal(sent[0].recipient, "updated@example.invalid");
  assert.equal(sent[0].idempotencyKey, "pfa-ack-ack-1-email");
  assert.equal(JSON.stringify(result).includes("updated@example.invalid"), false);
  const recheck = pool.calls.find(call => String(call.sql).startsWith("SELECT CASE WHEN o.channel"));
  assert.ok(recheck, "current consent/recipient query must run immediately before delivery");
  assert.deepEqual(recheck.params, ["outbox-1", "claim-token-1"]);
  const finalise = pool.calls.find(call => String(call.sql).includes("SET status='sent'"));
  assert.ok(String(finalise.sql).includes("claim_token=$2"), "finalisation must be fenced by claim token");
  assert.equal(finalise.params[1], "claim-token-1");
  assert.ok(pool.calls.some(call => String(call.sql).includes("SKIP LOCKED")));
  assert.ok(pool.calls.some(call => String(call.sql).includes("attempt_count >= $1")
    && call.params?.[0] === 8 && String(call.sql).includes("status='manual_review'")));
});

test("worker suppresses delivery when latest consent or recipient is unavailable", async () => {
  const pool = makePool([{
    outbox_id: "outbox-revoked", acknowledgement_id: "ack-revoked", channel: "email",
    attempt_count: 0, acknowledgement_number: "PFA-LB-2026-00000003",
    email: "donor@example.invalid", phone: null,
  }], { currentRecipient: null });
  let delivered = false;
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async () => { delivered = true; },
  });
  assert.equal(delivered, false);
  assert.deepEqual(result.results, [{ outboxId: "outbox-revoked", status: "manual_review" }]);
  assert.ok(pool.calls.some(call => String(call.sql).includes("consent_or_recipient_unavailable")));
});

test("delivery failure schedules bounded retry without exposing provider error text", async () => {
  const pool = makePool([{
    outbox_id: "outbox-2", acknowledgement_id: "ack-2", channel: "whatsapp",
    attempt_count: 2, acknowledgement_number: "PFA-LB-2026-00000002",
    email: null, phone: "+910000000000",
  }], { currentRecipient: "+919999999999" });
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async () => { const error = new Error("private provider payload"); error.code = "TEMP_UNAVAILABLE"; throw error; },
    now: () => new Date("2026-12-29T00:00:00Z"),
  });
  assert.deepEqual(result.results, [{ outboxId: "outbox-2", status: "retry_scheduled" }]);
  const update = pool.calls.find(call => String(call.sql).includes("SET status=$3"));
  assert.equal(update.params[2], "failed");
  assert.equal(update.params[4], "temp_unavailable");
  assert.equal(JSON.stringify(result).includes("private provider payload"), false);
});

test("worker does not finalise a claim that has been taken over by another worker", async () => {
  const pool = makePool([{
    outbox_id: "outbox-stale", acknowledgement_id: "ack-stale", channel: "email",
    attempt_count: 0, acknowledgement_number: "PFA-LB-2026-00000004",
    email: "donor@example.invalid", phone: null,
  }], { currentRecipient: "donor@example.invalid", finaliseRowCount: 0 });
  const result = await processAcknowledgementOutbox({ pool, deliver: async () => {} });
  assert.deepEqual(result.results, [{ outboxId: "outbox-stale", status: "claim_lost" }]);
  assert.equal(pool.calls.some(call => String(call.sql).includes("UPDATE public.acknowledgements SET delivery_status='sent'")), false);
});

test("worker refuses to run without a delivery adapter", async () => {
  const pool = makePool([]);
  await assert.rejects(
    processAcknowledgementOutbox({ pool }),
    /delivery adapter is required/
  );
});
