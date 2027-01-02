import test from "node:test";
import assert from "node:assert/strict";
import { createRefundWorkerRunner } from "../src/refund-worker-runner.js";
import { refundWorkerEnvironmentSchema } from "../src/refund-worker.js";

const tick = () => new Promise(resolve => setImmediate(resolve));

test("runs reconciliation before one submission and schedules the next cycle", async () => {
  const order = [];
  let scheduled;
  const runner = createRefundWorkerRunner({
    reconcileRefunds: async ({ limit }) => { order.push(["reconcile", limit]); },
    submitNextRefund: async () => { order.push(["submit"]); },
    setTimer(callback, delay) {
      assert.equal(delay, 15_000);
      scheduled = callback;
      return 1;
    },
    clearTimer() {},
  });
  assert.equal(runner.start(), true);
  assert.equal(runner.start(), false);
  await tick();
  assert.deepEqual(order, [["reconcile", 20], ["submit"]]);
  assert.equal(typeof scheduled, "function");
  await runner.stop();
  assert.deepEqual(runner.getState(), { started: true, stopped: true, running: false });
});

test("does not submit when reconciliation fails and logs no provider details", async () => {
  let submitted = false;
  let logged;
  const runner = createRefundWorkerRunner({
    reconcileRefunds: async () => { throw new Error("sensitive provider payload"); },
    submitNextRefund: async () => { submitted = true; },
    logger: { error: (...args) => { logged = args; } },
    setTimer: () => 1,
    clearTimer() {},
  });
  runner.start();
  await tick();
  assert.equal(submitted, false);
  assert.deepEqual(logged, ["pfa_refund_worker_cycle_failed", { errorType: "Error" }]);
  await runner.stop();
});

test("stop waits for an active cycle and prevents the next submission", async () => {
  let finishReconciliation;
  let submitted = false;
  let scheduled = false;
  const runner = createRefundWorkerRunner({
    reconcileRefunds: () => new Promise(resolve => { finishReconciliation = resolve; }),
    submitNextRefund: async () => { submitted = true; },
    setTimer: () => { scheduled = true; return 1; },
    clearTimer() {},
  });
  runner.start();
  const stopping = runner.stop();
  finishReconciliation();
  await stopping;
  assert.equal(submitted, false);
  assert.equal(scheduled, false);
});

test("refund worker environment requires separate submission and reconciliation databases", () => {
  const parsed = refundWorkerEnvironmentSchema.safeParse({
    REFUND_SUBMISSION_DATABASE_URL: "postgres://submission:pass@example.test/submission",
    REFUND_RECONCILIATION_DATABASE_URL: "postgres://reconcile:pass@example.test/reconcile",
    RAZORPAY_MODE: "test",
    RAZORPAY_KEY_ID: "rzp_test_key",
    RAZORPAY_KEY_SECRET: "secret",
  });
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.REFUND_WORKER_INTERVAL_MS, 15_000);
  assert.equal(parsed.data.REFUND_RECONCILIATION_BATCH_SIZE, 20);
});

test("refund worker environment rejects unsafe polling bounds", () => {
  const parsed = refundWorkerEnvironmentSchema.safeParse({
    REFUND_SUBMISSION_DATABASE_URL: "postgres://user:pass@example.test/db",
    REFUND_RECONCILIATION_DATABASE_URL: "postgres://user:pass@example.test/db",
    RAZORPAY_MODE: "test",
    RAZORPAY_KEY_ID: "rzp_test_key",
    RAZORPAY_KEY_SECRET: "secret",
    REFUND_WORKER_INTERVAL_MS: "10",
  });
  assert.equal(parsed.success, false);
});
