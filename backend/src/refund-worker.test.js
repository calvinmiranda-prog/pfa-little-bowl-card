import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRefundWorkerRuntime,
  refundWorkerEnvironmentSchema,
} from "./refund-worker.js";

const env = {
  REFUND_SUBMISSION_DATABASE_URL: "postgres://submission.invalid/db",
  REFUND_RECONCILIATION_DATABASE_URL: "postgres://reconcile.invalid/db",
  RAZORPAY_MODE: "test",
  RAZORPAY_KEY_ID: "rzp_test_example",
  RAZORPAY_KEY_SECRET: "test-secret-placeholder",
};

function dependencies({ failAt = 0 } = {}) {
  const pools = [];
  const optionsSeen = [];
  let providerOptions;
  const poolFactory = options => {
    optionsSeen.push(options);
    if (optionsSeen.length === failAt) throw new Error("pool construction failed");
    const pool = {
      calls: [],
      ended: false,
      async query(sql, params) {
        this.calls.push({ sql, params });
        return { rows: [], rowCount: 0 };
      },
      async end() { this.ended = true; },
    };
    pools.push(pool);
    return pool;
  };
  const providerFactory = options => {
    providerOptions = options;
    return {
      async createRefund() { throw new Error("not invoked in startup test"); },
      async getRefunds() { return { items: [], incomplete: false }; },
      async getRefund() { return null; },
    };
  };
  return { pools, optionsSeen, poolFactory, providerFactory, getProviderOptions: () => providerOptions };
}

test("refund worker requires two distinct restricted database URLs", () => {
  assert.equal(refundWorkerEnvironmentSchema.safeParse(env).success, true);
  assert.equal(refundWorkerEnvironmentSchema.safeParse({
    DATABASE_URL: "postgres://shared.invalid/db",
    RAZORPAY_KEY_ID: env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: env.RAZORPAY_KEY_SECRET,
  }).success, false);
  assert.equal(refundWorkerEnvironmentSchema.safeParse({
    ...env, RAZORPAY_KEY_ID: "rzp_live_mismatch",
  }).success, false);
  assert.equal(refundWorkerEnvironmentSchema.safeParse({
    ...env, RAZORPAY_MODE: "live", RAZORPAY_KEY_ID: "rzp_live_example",
  }).success, true);
  assert.equal(refundWorkerEnvironmentSchema.safeParse({
    ...env, RAZORPAY_MODE: "live", RAZORPAY_KEY_ID: "rzp_test_example",
  }).success, false);
});

test("runtime creates separate pools for submission and reconciliation identities", () => {
  const deps = dependencies();
  const runtime = buildRefundWorkerRuntime({
    env,
    poolFactory: deps.poolFactory,
    providerFactory: deps.providerFactory,
    logger: { error() {} },
  });
  assert.ok(runtime.runner);
  assert.notEqual(runtime.submissionPool, runtime.reconciliationPool);
  assert.equal(deps.pools.length, 2);
  assert.equal(deps.optionsSeen[0].connectionString, env.REFUND_SUBMISSION_DATABASE_URL);
  assert.equal(deps.optionsSeen[1].connectionString, env.REFUND_RECONCILIATION_DATABASE_URL);
  assert.equal(deps.optionsSeen[0].application_name, "pfa_refund_submission_worker");
  assert.equal(deps.optionsSeen[1].application_name, "pfa_refund_reconciliation_worker");
  assert.equal(deps.optionsSeen[0].ssl.rejectUnauthorized, true);
  assert.equal(deps.optionsSeen[1].ssl.rejectUnauthorized, true);
  assert.equal(deps.getProviderOptions().keyId, env.RAZORPAY_KEY_ID);
  assert.equal(runtime.runner.getState().started, false);
});

test("invalid environment fails closed without creating database pools", () => {
  const deps = dependencies();
  const runtime = buildRefundWorkerRuntime({
    env: { ...env, REFUND_RECONCILIATION_DATABASE_URL: "" },
    poolFactory: deps.poolFactory,
    providerFactory: deps.providerFactory,
  });
  assert.equal(runtime.config, null);
  assert.equal(runtime.runner, null);
  assert.equal(deps.pools.length, 0);
});

test("partial pool startup closes the first pool if the second cannot be created", async () => {
  const deps = dependencies({ failAt: 2 });
  assert.throws(() => buildRefundWorkerRuntime({
    env,
    poolFactory: deps.poolFactory,
    providerFactory: deps.providerFactory,
  }), /pool construction failed/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deps.pools.length, 1);
  assert.equal(deps.pools[0].ended, true);
});
