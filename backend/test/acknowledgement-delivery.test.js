import test from "node:test";
import assert from "node:assert/strict";
import { processAcknowledgementOutbox } from "../src/acknowledgement-delivery.js";

function makePool({ claimed = [], contexts = {}, finalStatus = "sent" } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      const q = String(sql);
      calls.push({ q, params });
      if (q.includes("pfa_claim_acknowledgement_batch")) return { rows: claimed, rowCount: claimed.length };
      if (q.includes("pfa_get_acknowledgement_send_context")) {
        return { rows: contexts[params[0]] ? [contexts[params[0]]] : [], rowCount: contexts[params[0]] ? 1 : 0 };
      }
      if (q.includes("pfa_finalize_acknowledgement_delivery")) return { rows: [{ status: finalStatus }], rowCount: 1 };
      throw new Error("Unexpected direct SQL or unknown database call: " + q);
    },
  };
}

const item = {
  outbox_id: "outbox-1", acknowledgement_id: "ack-1",
  acknowledgement_number: "PFA-LB-2026-00000001", channel: "email",
  attempt_count: 1, claim_token: "11111111-1111-4111-8111-111111111111",
};

test("worker uses only function API and sends current consent-checked context", async () => {
  const pool = makePool({ claimed: [item], contexts: { "outbox-1": { recipient: "updated@example.invalid", acknowledgement_number: item.acknowledgement_number } } });
  const sent = [];
  const result = await processAcknowledgementOutbox({ pool, deliver: async input => sent.push(input) });
  assert.equal(result.claimed, 1);
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "sent" }]);
  assert.equal(sent[0].recipient, "updated@example.invalid");
  assert.equal(sent[0].idempotencyKey, "pfa-ack-ack-1-email");
  assert.equal(JSON.stringify(result).includes("updated@example.invalid"), false);
  assert.equal(pool.calls.length, 3);
  assert.match(pool.calls[0].q, /pfa_claim_acknowledgement_batch/);
  assert.match(pool.calls[1].q, /pfa_get_acknowledgement_send_context/);
  assert.match(pool.calls[2].q, /pfa_finalize_acknowledgement_delivery/);
});

test("worker suppresses delivery when function returns no current consent/recipient", async () => {
  const pool = makePool({ claimed: [item], finalStatus: "manual_review" });
  let delivered = false;
  const result = await processAcknowledgementOutbox({ pool, deliver: async () => { delivered = true; } });
  assert.equal(delivered, false);
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "manual_review" }]);
  assert.equal(pool.calls[2].params[2], "suppressed");
});

test("delivery failure schedules bounded retry through finalisation function", async () => {
  const pool = makePool({
    claimed: [item],
    contexts: { "outbox-1": { recipient: "+919999999999", acknowledgement_number: item.acknowledgement_number } },
    finalStatus: "failed",
  });
  const result = await processAcknowledgementOutbox({
    pool,
    deliver: async () => { const error = new Error("private provider payload"); error.code = "TEMP_UNAVAILABLE"; throw error; },
    now: () => new Date("2026-12-29T00:00:00Z"),
  });
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "retry_scheduled" }]);
  assert.equal(pool.calls[2].params[2], "retry");
  assert.equal(pool.calls[2].params[3], "temp_unavailable");
  assert.equal(JSON.stringify(result).includes("private provider payload"), false);
});

test("worker reports a lost claim without direct finalisation SQL", async () => {
  const pool = makePool({ claimed: [item], contexts: { "outbox-1": { recipient: "x@example.invalid", acknowledgement_number: item.acknowledgement_number } }, finalStatus: "claim_lost" });
  const result = await processAcknowledgementOutbox({ pool, deliver: async () => {} });
  assert.deepEqual(result.results, [{ outboxId: "outbox-1", status: "claim_lost" }]);
  assert.ok(pool.calls.every(call => call.q.includes("private.pfa_")));
});

test("worker validates dependencies and batch limits", async () => {
  await assert.rejects(processAcknowledgementOutbox({ pool: {}, deliver: async () => {} }), /function adapter/);
  const pool = makePool();
  await assert.rejects(processAcknowledgementOutbox({ pool, deliver: async () => {}, batchSize: 101 }), /batch size/);
  await assert.rejects(processAcknowledgementOutbox({ pool, deliver: async () => {}, maxAttempts: 9 }), /maximum attempts/);
});
