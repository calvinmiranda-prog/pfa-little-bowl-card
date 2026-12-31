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
  DATABASE_URL: z.string().min(1),
  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  REFUND_WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
  REFUND_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
});

export function buildRefundWorkerRuntime({ env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const parsed = refundWorkerEnvironmentSchema.safeParse(env);
  if (!parsed.success) {
    return { config: null, runner: null, pool: null };
  }
  const config = parsed.data;
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    ssl: {
      ca: readFileSync(fileURLToPath(new URL("../certs/prod-ca-2021.crt", import.meta.url)), "utf8"),
      rejectUnauthorized: true,
    },
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  });
  const provider = createRazorpayProvider({
    keyId: config.RAZORPAY_KEY_ID,
    keySecret: config.RAZORPAY_KEY_SECRET,
    fetchImpl,
  });
  const submitNextRefund = createRefundSubmissionWorker({ pool, provider });
  const reconcileRefunds = createRefundReconciliationWorker({ pool, provider });
  const runner = createRefundWorkerRunner({
    submitNextRefund,
    reconcileRefunds,
    intervalMs: config.REFUND_WORKER_INTERVAL_MS,
    batchSize: config.REFUND_RECONCILIATION_BATCH_SIZE,
    logger,
  });
  return { config, pool, runner };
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
      await runtime.pool.end();
    };
    process.once("SIGTERM", () => { void shutdown().then(() => process.exit(0)); });
    process.once("SIGINT", () => { void shutdown().then(() => process.exit(0)); });
    runtime.runner.start();
  }
}
