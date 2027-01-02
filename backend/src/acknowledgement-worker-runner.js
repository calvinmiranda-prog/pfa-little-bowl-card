/**
 * Sequential acknowledgement-outbox polling runner.
 * Provider delivery is injected; this module has no provider-specific dependency.
 */
export function createAcknowledgementWorkerRunner({
  processBatch,
  intervalMs = 15_000,
  batchSize = 10,
  logger = console,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  if (typeof processBatch !== "function") {
    throw new TypeError("Acknowledgement batch processor is required.");
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 300_000) {
    throw new TypeError("Acknowledgement worker interval must be between 1 and 300 seconds.");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new TypeError("Acknowledgement worker batch size is invalid.");
  }

  let started = false;
  let stopped = false;
  let running = false;
  let timer = null;
  let idleWaiters = [];

  async function cycle() {
    if (stopped || running) return;
    running = true;
    try {
      const result = await processBatch({ batchSize });
      logger.info?.("pfa_acknowledgement_worker_cycle_completed", {
        claimed: Number.isInteger(result?.claimed) ? result.claimed : 0,
      });
    } catch (error) {
      // Never log donor data, recipient details, provider payloads or credentials.
      logger.error?.("pfa_acknowledgement_worker_cycle_failed", {
        errorType: error?.name === "Error" ? "Error" : "WorkerError",
      });
    } finally {
      running = false;
      for (const resolve of idleWaiters) resolve();
      idleWaiters = [];
      if (!stopped) timer = setTimer(() => { void cycle(); }, intervalMs);
    }
  }

  return Object.freeze({
    start() {
      if (started) return false;
      started = true;
      stopped = false;
      void cycle();
      return true;
    },
    async stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      if (running) await new Promise(resolve => idleWaiters.push(resolve));
    },
    getState() {
      return { started, stopped, running };
    },
  });
}
