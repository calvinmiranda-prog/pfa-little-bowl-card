/**
 * Sequential polling runner for the refund submission and reconciliation cores.
 * This module is intentionally separate from the public HTTP server.
 */
export function createRefundWorkerRunner({
  submitNextRefund,
  reconcileRefunds,
  intervalMs = 15_000,
  batchSize = 20,
  logger = console,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  if (typeof submitNextRefund !== "function" || typeof reconcileRefunds !== "function") {
    throw new TypeError("Refund worker functions are required.");
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 300_000) {
    throw new TypeError("Refund worker interval must be between 1 and 300 seconds.");
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new TypeError("Refund reconciliation batch size is invalid.");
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
      await reconcileRefunds({ limit: batchSize });
      if (!stopped) await submitNextRefund();
    } catch (error) {
      // Never log provider payloads, donor data, SQL text or credentials.
      logger.error?.("pfa_refund_worker_cycle_failed", {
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
