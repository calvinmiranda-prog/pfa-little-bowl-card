import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { createRazorpayProvider } from "./razorpay-provider.js";
import { createRefundSubmissionWorker } from "./refund-submission-worker.js";
import { createRefundReconciliationWorker } from "./refund-reconciliation-worker.js";
import { createRefundWorkerRunner } from "./refund-worker-runner.js";

const { Pool } = pg;

export const refundWorkerEnvironmentSchema = z.object({
  // Each URL must authenticate as a dedicated LOGIN member of exactly one
  // matching NOLOGIN worker API group. The public API DATABASE_URL is not used.
  REFUND_SUBMISSION_DATABASE_URL: z.string().min(1),
  REFUND_RECONCILIATION_DATABASE_URL: z.string().min(1),
  RAZORPAY_MODE: z.enum(["test", "live"]),
  RAZORPAY_KEY_ID: z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/),
  RAZORPAY_KEY_SECRET: z.string().min(1),
}).superRefine((config, ctx) => {
  if (!config.RAZORPAY_KEY_ID.startsWith("rzp_" + config.RAZORPAY_MODE + "_")) {
    ctx.addIssue({ code: "custom", path: ["RAZORPAY_KEY_ID"], message: "Razorpay key prefix must match the explicitly selected mode." });
  }
});

/*
  REFUND_WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
  REFUND_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
});

export function buildRefundWorkerRuntime({
  env = process.env,
  fetchImpl = fetch,
  logger = console,
  poolFactory = options => new Pool(options),
  providerFactory = createRazorpayProvider,
} = {}) {
  const parsed = refundWorkerEnvironmentSchema.safeParse(env);
  if (!parsed.success) {
    return { config: null, runner: null, submissionPool: null, reconciliationPool: null };
  }
  const config = parsed.data;
  const tls = {
    ca: readFileSync(fileURLToPath(new URL("../certs/prod-ca-2021.crt", import.meta.url)), "utf8"),
    rejectUnauthorized: true,
  };
  const poolOptions = {
    ssl: tls,
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  };
  let submissionPool;
  let reconciliationPool;
  try {
    submissionPool = poolFactory({
      ...poolOptions,
      connectionString: config.REFUND_SUBMISSION_DATABASE_URL,
      application_name: "pfa_refund_submission_worker",
    });
    reconciliationPool = poolFactory({
      ...poolOptions,
      connectionString: config.REFUND_RECONCILIATION_DATABASE_URL,
      application_name: "pfa_refund_reconciliation_worker",
    });
    if (!submissionPool || typeof submissionPool.query !== "function"
        || !reconciliationPool || typeof reconciliationPool.query !== "function"
        || submissionPool === reconciliationPool) {
      throw new TypeError("Separate refund worker database pools are required.");
    }
  } catch (error) {
    // If the second pool fails during construction, close the first one.
    if (submissionPool) void submissionPool.end?.();
    throw error;
  }

  const provider = providerFactory({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  const submitNextRefund = createRefundSubmissionWorker({ pool: submissionPool, provider });
  const reconcileRefunds = createRefundReconciliationWorker({ pool: reconciliationPool, provider });
  const runner = createRefundWorkerRunner({
    submitNextRefund,
    reconcileRefunds,
    intervalMs: config.REFUND_WORKER_INTERVAL_MS,
    batchSize: config.REFUND_RECONCILIATION_BATCH_SIZE,
    logger,
  });
  return { config, submissionPool, reconciliationPool, runner };
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const runtime = buildRefundWorkerRuntime();
  if (!runtime.config) {
    console.error("Missing or invalid refund worker environment; worker not started.");
    process.exitCode = 1;
  } else {
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      await runtime.runner.stop();
      await Promise.all([
        runtime.submissionPool.end(),
        runtime.reconciliationPool.end(),
      ]);
    };
    process.once("SIGTERM", () => { void shutdown().then(() => process.exit(0)); });
    process.once("SIGINT", () => { void shutdown().then(() => process.exit(0)); });
    runtime.runner.start();
  }
}
