import test from "node:test";
import assert from "node:assert/strict";
import { createAcknowledgementWorkerRunner } from "../src/acknowledgement-worker-runner.js";

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test("runner processes one batch immediately and schedules the next cycle", async () => {
  const timers = [];
  const calls = [];
  const runner = createAcknowledgementWorkerRunner({
    processBatch: async input => { calls.push(input); return { claimed: 2 }; },
    setTimer: callback => { timers.push(callback); return timers.length; },
    clearTimer: () => {},
    logger: { info() {}, error() {} },
  });
  assert.equal(runner.start(), true);
  assert.equal(runner.start(), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ batchSize: 10 }]);
  assert.equal(timers.length, 1);
  await runner.stop();
  assert.equal(runner.getState().stopped, true);
});

test("runner shutdown waits for an in-flight batch and schedules no further work", async () => {
  const gate = deferred();
  let calls = 0;
  const timers = [];
  const runner = createAcknowledgementWorkerRunner({
    processBatch: async () => { calls += 1; await gate.promise; return { claimed: 1 }; },
    setTimer: callback => { timers.push(callback); return timers.length; },
    clearTimer: () => {},
    logger: { info() {}, error() {} },
  });
  runner.start();
  const stopping = runner.stop();
  gate.resolve();
  await stopping;
  assert.equal(calls, 1);
  assert.equal(timers.length, 0);
  assert.equal(runner.getState().running, false);
});

test("runner contains cycle failures and keeps polling", async () => {
  const timers = [];
  const logged = [];
  const runner = createAcknowledgementWorkerRunner({
    processBatch: async () => { throw new Error("private provider payload"); },
    setTimer: callback => { timers.push(callback); return timers.length; },
    clearTimer: () => {},
    logger: { info() {}, error: (...args) => logged.push(args) },
  });
  runner.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.length, 1);
  assert.deepEqual(logged, [["pfa_acknowledgement_worker_cycle_failed", { errorType: "Error" }]]);
  await runner.stop();
});

test("runner rejects missing processor and unsafe polling bounds", () => {
  assert.throws(() => createAcknowledgementWorkerRunner({}), /processor/);
  assert.throws(() => createAcknowledgementWorkerRunner({ processBatch: async () => {}, intervalMs: 999 }), /interval/);
  assert.throws(() => createAcknowledgementWorkerRunner({ processBatch: async () => {}, batchSize: 101 }), /batch size/);
});
