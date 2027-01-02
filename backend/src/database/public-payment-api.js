/**
 * Allowlisted database-function adapter for public PFA payment operations.
 *
 * This module intentionally exposes no generic SQL/RPC method. The API login
 * should receive EXECUTE only on the named functions and no table privileges.
 * Worker and staff functions belong in separate adapters and credentials.
 */
export function createPublicPaymentDatabaseApi({ pool }) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL query client is required.");
  }

  return Object.freeze({
    async createDonationRequest(payload) {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new TypeError("A validated donation payload is required.");
      }
      const result = await pool.query(
        "SELECT private.pfa_create_public_donation_request($1::jsonb) AS request_id",
        [JSON.stringify(payload)],
      );
      const requestId = result.rows?.[0]?.request_id;
      if (result.rowCount !== 1 || !requestId) {
        throw new Error("Donation request creation returned no identifier.");
      }
      return requestId;
    },

    async requestFullRefund({ capabilityHash, idempotencyHash }) {
      if (typeof capabilityHash !== "string" || !/^[0-9a-f]{64}$/.test(capabilityHash)
          || typeof idempotencyHash !== "string" || !/^[0-9a-f]{64}$/.test(idempotencyHash)) {
        throw new TypeError("Hashed refund capability and idempotency key are required.");
      }
      // Select only the one result field consumed by the public route. Never
      // use SELECT * against a SECURITY DEFINER function returning ledger data.
      return pool.query(
        "SELECT created_now FROM private.pfa_request_full_refund_by_capability($1::text, $2::text)",
        [capabilityHash, idempotencyHash],
      );
    },
  });
}
