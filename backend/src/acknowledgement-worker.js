import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { processAcknowledgementOutbox } from "./acknowledgement-delivery.js";
import { createAcknowledgementWorkerRunner } from "./acknowledgement-worker-runner.js";

const { Pool } = pg;

export const acknowledgementWorkerEnvironmentSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PFA_ACKNOWLEDGEMENT_PROVIDER_MODULE: z.string().min(1),
  ACKNOWLEDGEMENT_WORKER_INTERVAL_MS: z.coerce.number().int().min(1_000).max(300_000).default(15_000),
  ACKNOWLEDGEMENT_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(10),
});

export async function buildAcknowledgementWorkerRuntime({
  env = process.env,
  logger = console,
  providerModuleLoader = specifier => import(specifier),
} = {}) {
  const parsed = acknowledgementWorkerEnvironmentSchema.safeParse(env);
  if (!parsed.success) return { config: null, runner: null, pool: null };
  const config = parsed.data;

  // The deployment supplies a separately reviewed adapter module. No channel,
  // provider, recipient format or credentials are assumed by this worker.
  const loaded = await providerModuleLoader(config.PFA_ACKNOWLEDGEMENT_PROVIDER_MODULE);
  const deliver = loaded?.deliverAcknowledgement;
  if (typeof deliver !== "function") {
    throw new TypeError("Acknowledgement provider module must export deliverAcknowledgement.");
  }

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
  const processBatch = ({ batchSize }) => processAcknowledgementOutbox({
    pool,
    deliver,
    batchSize,
  });
  const runner = createAcknowledgementWorkerRunner({
    processBatch,
    intervalMs: config.ACKNOWLEDGEMENT_WORKER_INTERVAL_MS,
    batchSize: config.ACKNOWLEDGEMENT_WORKER_BATCH_SIZE,
    logger,
  });
  return { config, pool, runner };
}

const isDirectExecution = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  try {
    const runtime = await buildAcknowledgementWorkerRuntime();
    if (!runtime.config) {
      console.error("Missing or invalid acknowledgement worker environment; worker not started.");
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
  } catch (error) {
    // Startup errors are deliberately reduced to a type; never print module
    // paths, provider configuration, database URLs or provider error payloads.
    console.error("Acknowledgement worker startup failed:", error?.name === "Error" ? "Error" : "WorkerError");
    process.exitCode = 1;
  }
}
