import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { randomUUID, createHash } from "node:crypto";
import { claimOrderAttempt } from "./order-attempts.js";
import { createOrderHandler } from "./order-handler.js";
import { createOrRecoverOrder } from "./provider-orders.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
test("PostgreSQL enforces order-attempt identity, uniqueness and state rules", {
  skip: !databaseUrl,
}, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const sponsorRequestId = randomUUID();
  const claimRequestId = randomUUID();
  const concurrentRequestId = randomUUID();
  const paymentId = randomUUID();
  const attemptId = randomUUID();
  const keyHash = createHash("sha256").update(randomUUID()).digest();
  const receipt = "pfa_" + randomUUID().replaceAll("-", "");
  const providerOrderId = "order_" + randomUUID().replaceAll("-", "");
  try {
    await pool.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Test Donor', 'general', 250000, 'INR')",
      [sponsorRequestId],
    );
    await pool.query(
      `INSERT INTO public.payment_transactions
         (id, sponsor_day_request_id, amount_paise, currency, payment_method)
       VALUES ($1, $2, 250000, 'INR', 'online')`,
      [paymentId, sponsorRequestId],
    );

    await pool.query(
      `INSERT INTO public.payment_order_attempts
         (id, request_type, request_id, idempotency_key_hash,
          payment_transaction_id, amount_paise, currency, provider_receipt, state)
       VALUES ($1, 'sponsor_day', $2, $3, $4, 250000, 'INR', $5, 'creating')`,
      [attemptId, sponsorRequestId, keyHash, paymentId, receipt],
    );

    await assert.rejects(
      pool.query(
        `UPDATE public.payment_order_attempts SET amount_paise = 250001 WHERE id = $1`,
        [attemptId],
      ),
      /identity and financial snapshot are immutable|amount\/currency does not match/i,
    );

    await assert.rejects(
      pool.query(
        `UPDATE public.payment_order_attempts SET state = 'completed' WHERE id = $1`,
        [attemptId],
      ),
      /provider_order_id|check constraint/i,
    );

    await assert.rejects(
      pool.query(
        `INSERT INTO public.payment_order_attempts
           (request_type, request_id, idempotency_key_hash,
            payment_transaction_id, amount_paise, currency, provider_receipt, state)
         VALUES ('sponsor_day', $1, $2, $3, 250000, 'INR', $4, 'creating')`,
        [sponsorRequestId, createHash("sha256").update(randomUUID()).digest(), randomUUID(), "pfa_" + randomUUID().replaceAll("-", "")],
      ),
      /payment transaction does not exist/i,
    );

    await assert.rejects(
      pool.query(
        `INSERT INTO public.payment_order_attempts
           (request_type, request_id, idempotency_key_hash,
            payment_transaction_id, amount_paise, currency, provider_receipt, state)
         VALUES ('sponsor_day', $1, $2, $3, 250000, 'INR', $4, 'creating')`,
        [sponsorRequestId, createHash("sha256").update(randomUUID()).digest(), paymentId, "pfa_" + randomUUID().replaceAll("-", "")],
      ),
      /duplicate key|unique constraint/i,
    );

    await pool.query(
      `UPDATE public.payment_order_attempts
          SET state = 'created', provider_order_id = $1
        WHERE id = $2`,
      [providerOrderId, attemptId],
    );
    await pool.query(
      `UPDATE public.payment_order_attempts
          SET state = 'completed', reconciled_at = now()
        WHERE id = $1`,
      [attemptId],
    );

    const stored = await pool.query(
      "SELECT state, provider_order_id FROM public.payment_order_attempts WHERE id = $1",
      [attemptId],
    );
    assert.equal(stored.rows[0].state, "completed");
    assert.equal(stored.rows[0].provider_order_id, providerOrderId);

    const rls = await pool.query(
      "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.payment_order_attempts'::regclass",
    );
    assert.equal(rls.rows[0].relrowsecurity, true);

    const role = await pool.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
         FROM pg_roles WHERE rolname = 'pfa_payment_runtime'`,
    );
    assert.deepEqual(role.rows[0], {
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
    });

    const roleClient = await pool.connect();
    try {
      await roleClient.query("SET ROLE pfa_payment_runtime");
      await assert.rejects(
        roleClient.query("SELECT donor_name FROM public.sponsor_day_requests"),
        /permission denied/i,
      );
      await assert.rejects(
        roleClient.query("SELECT capability_hash FROM private.pfa_donor_refund_capabilities"),
        /permission denied/i,
      );
    } finally {
      await roleClient.query("RESET ROLE");
      roleClient.release();
    }

    await pool.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'Runtime Test Donor', 'general', 125000, 'INR')",
      [claimRequestId],
    );
    const runtimePool = {
      async connect() {
        const client = await pool.connect();
        await client.query("SET ROLE pfa_payment_runtime");
        return {
          query: (...args) => client.query(...args),
          release: async () => {
            await client.query("RESET ROLE");
            client.release();
          },
        };
      },
    };
    const idempotencyKey = randomUUID().replaceAll("-", "");
    const claim = await claimOrderAttempt({
      pool: runtimePool,
      requestType: "sponsor_day",
      requestId: claimRequestId,
      idempotencyKey,
      minimumOnlineAmountPaise: 10000, // CI fixture policy only; not a PFA-approved production amount.
    });
    assert.equal(claim.action, "claimed");
    assert.equal(claim.amountPaise, 125000);
    assert.equal(claim.currency, "INR");

    // The payment INSERT ran under the NO-BYPASSRLS runtime role. Confirm
    // the v4 invoker-rights AFTER trigger updated only the request summary.
    const syncedSummary = await pool.query(
      "SELECT payment_status FROM public.sponsor_day_requests WHERE id = $1",
      [claimRequestId],
    );
    assert.equal(syncedSummary.rows[0].payment_status, "pending");

    const replay = await claimOrderAttempt({
      pool: runtimePool,
      requestType: "sponsor_day",
      requestId: claimRequestId,
      idempotencyKey,
      minimumOnlineAmountPaise: 10000, // CI fixture policy only.
    });
    assert.equal(replay.action, "reconcile_or_wait");
    assert.equal(replay.attemptId, claim.attemptId);

    const otherKey = await claimOrderAttempt({
      pool: runtimePool,
      requestType: "sponsor_day",
      requestId: claimRequestId,
      idempotencyKey: randomUUID().replaceAll("-", ""),
      minimumOnlineAmountPaise: 10000, // CI fixture policy only.
    });
    assert.equal(otherKey.action, "conflict");

    // Exercise actual PostgreSQL row locking with two concurrent distinct keys.
    await pool.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI Concurrent Claim Donor', 'general', 125000, 'INR')",
      [concurrentRequestId],
    );
    const concurrentClaims = await Promise.all([
      claimOrderAttempt({
        pool: runtimePool, requestType: "sponsor_day", requestId: concurrentRequestId,
        idempotencyKey: randomUUID().replaceAll("-", ""), minimumOnlineAmountPaise: 10000,
      }),
      claimOrderAttempt({
        pool: runtimePool, requestType: "sponsor_day", requestId: concurrentRequestId,
        idempotencyKey: randomUUID().replaceAll("-", ""), minimumOnlineAmountPaise: 10000,
      }),
    ]);
    assert.equal(concurrentClaims.filter((result) => result.action === "claimed").length, 1);
    assert.equal(concurrentClaims.filter((result) => result.action === "conflict").length, 1);


  } finally {
    await pool.query("DELETE FROM public.payment_order_attempts WHERE id = $1", [attemptId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_order_attempts WHERE request_id = $1", [concurrentRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_transactions WHERE sponsor_day_request_id = $1", [concurrentRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.sponsor_day_requests WHERE id = $1", [concurrentRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_order_attempts WHERE request_id = $1", [claimRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_transactions WHERE sponsor_day_request_id = $1", [claimRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.sponsor_day_requests WHERE id = $1", [claimRequestId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_transactions WHERE id = $1", [paymentId]).catch(() => {});
    await pool.query("DELETE FROM public.sponsor_day_requests WHERE id = $1", [sponsorRequestId]).catch(() => {});
    await pool.end();
  }
});


test("HTTP order handler creates one provider order and reuses it on replay under restricted PostgreSQL role", {
  skip: !databaseUrl,
}, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const requestId = randomUUID();
  const idempotencyKey = randomUUID().replaceAll("-", "");
  let providerCreates = 0;
  const runtimePool = {
    async connect() {
      const client = await pool.connect();
      await client.query("SET ROLE pfa_payment_runtime");
      return {
        query: (...args) => client.query(...args),
        release: async () => {
          await client.query("RESET ROLE");
          client.release();
        },
      };
    },
  };
  const provider = {
    async createOrder(payload) {
      providerCreates += 1;
      return {
        id: "order_" + randomUUID().replaceAll("-", ""),
        receipt: payload.receipt,
        amount: payload.amount,
        currency: payload.currency,
        notes: payload.notes,
      };
    },
    async getOrdersByReceipt() {
      return { items: [], incomplete: false, count: 0 };
    },
  };
  const handler = createOrderHandler({
    pool: runtimePool,
    provider,
    keyId: "rzp_test_key",
    orderPolicy: { minimumOnlineAmountPaise: 10000 }, // Disposable CI policy only.
    claimAttempt: claimOrderAttempt,
    orderFlow: createOrRecoverOrder,
  });
  const invoke = async (key) => {
    const res = {
      statusCode: 200,
      body: null,
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };
    const req = {
      body: { requestType: "sponsor_day", requestId },
      get(name) { return name.toLowerCase() === "idempotency-key" ? key : undefined; },
    };
    await handler(req, res, (error) => { throw error; });
    return res;
  };

  try {
    await pool.query(
      "INSERT INTO public.sponsor_day_requests (id, sponsorship_date, donor_name, dedication_category, amount_paise, currency) VALUES ($1, CURRENT_DATE, 'CI HTTP Donor', 'general', 75000, 'INR')",
      [requestId],
    );

    // Two simultaneous HTTP requests with the same key must claim one
    // durable attempt and make at most one provider create call.
    const concurrentSameKey = await Promise.all([
      invoke(idempotencyKey),
      invoke(idempotencyKey),
    ]);
    assert.equal(concurrentSameKey.filter((res) => res.statusCode === 201).length, 1);
    assert.ok(concurrentSameKey.every((res) => [200, 201, 202].includes(res.statusCode)));
    assert.equal(providerCreates, 1);

    const firstOrder = concurrentSameKey.find((res) => res.statusCode === 201).body.orderId;
    assert.match(firstOrder, /^order_/);

    const replay = await invoke(idempotencyKey);
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.body.orderId, firstOrder);
    assert.equal(replay.body.reused, true);
    assert.equal(providerCreates, 1);

    const differentKey = await invoke(randomUUID().replaceAll("-", ""));
    assert.equal(differentKey.statusCode, 409);
    assert.equal(providerCreates, 1);
  } finally {
    await pool.query("DELETE FROM public.payment_order_attempts WHERE request_id = $1", [requestId]).catch(() => {});
    await pool.query("DELETE FROM public.payment_transactions WHERE sponsor_day_request_id = $1", [requestId]).catch(() => {});
    await pool.query("DELETE FROM public.sponsor_day_requests WHERE id = $1", [requestId]).catch(() => {});
    await pool.end();
  }
});

test("public donation writer inserts request, consent and privacy evidence atomically under restricted runtime role", {
  skip: !databaseUrl,
}, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const runtimePool = {
    async query(...args) {
      const client = await pool.connect();
      try {
        await client.query("SET ROLE pfa_payment_runtime");
        return await client.query(...args);
      } finally {
        await client.query("RESET ROLE").catch(() => {});
        client.release();
      }
    },
  };
  const { createPublicDonationRequest } = await import("./public-donation-writer.js");
  let requestId;
  const idempotencyKey = randomUUID();
  const policyDocument = {
    version: "ci-policy-1",
    privacyNoticeVersion: "ci-privacy-1",
    privacyNoticeText: "CI-only privacy notice.",
    retentionScheduleId: "ci-retention-1",
    retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
    contactFields: { donorNameRequired: true, phone: "optional", email: "optional" },
    consentRules: [{
      purpose: "receipt", channel: "email", wordingVersion: "ci-receipt-v1",
      wording: "CI-only receipt wording.", required: false,
    }],
    sponsorDay: {
      enabled: true,
      allowedCategories: ["memorial", "birthday", "anniversary", "general"],
      maxMessageLength: 300,
    },
    flexibleDonation: {
      enabled: true, maxPurposeLength: 200, maxMessageLength: 300,
    },
  };
  try {
    await pool.query(
      `INSERT INTO private.pfa_donation_policy_versions
       (policy_version, policy_document, effective_at, expires_at, active)
       VALUES ($1, $2::jsonb, now() - interval '1 minute', now() + interval '1 hour', true)
       ON CONFLICT (policy_version) DO UPDATE SET
         policy_document = EXCLUDED.policy_document,
         effective_at = EXCLUDED.effective_at,
         expires_at = EXCLUDED.expires_at,
         active = true`,
      ["ci-policy-1", JSON.stringify(policyDocument)],
    );
    const policyCheck = await pool.query(
      "SELECT policy_version, active, effective_at <= now() AS effective, expires_at > now() AS unexpired, policy_document->>'version' AS document_version, policy_document->>'privacyNoticeVersion' AS privacy_version, policy_document->>'retentionScheduleId' AS retention_id, policy_document->>'retentionEffectiveAt' AS retention_at FROM private.pfa_donation_policy_versions WHERE policy_version = $1",
      ["ci-policy-1"],
    );
    assert.deepEqual(policyCheck.rows[0], {
      policy_version: "ci-policy-1", active: true, effective: true, unexpired: true,
      document_version: "ci-policy-1", privacy_version: "ci-privacy-1",
      retention_id: "ci-retention-1", retention_at: "2026-12-28T00:00:00.000Z",
    });
    const requestSubmission = {
      ok: true,
      refundCapability: Buffer.alloc(32).toString("base64url"),
      request: {
        sponsorshipDate: "2027-01-10",
        amountPaise: 250000,
        donorName: "CI Public Intake Donor",
        phone: "9999999999",
        dedicationCategory: "birthday",
        amountPaise: 250000,
        currency: "INR",
        privacyNoticeAccepted: true,
        policyVersion: "ci-policy-1",
        privacyNoticeVersion: "ci-privacy-1",
        retentionScheduleId: "ci-retention-1",
        retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
      },
      consentEvents: [{
        purpose: "receipt", channel: "email", consented: true,
        wordingVersion: "ci-receipt-v1", policyVersion: "ci-policy-1",
      }],
    };
    // Race two independent sessions using the same key. Both callers must
    // receive the single committed request UUID.
    const [created, concurrentDuplicate] = await Promise.all([
      createPublicDonationRequest({
        pool: runtimePool, requestType: "sponsor_day", idempotencyKey,
        submission: requestSubmission,
      }),
      createPublicDonationRequest({
        pool: runtimePool, requestType: "sponsor_day", idempotencyKey,
        submission: requestSubmission,
      }),
    ]);
    assert.equal(created.ok, true);
    assert.equal(concurrentDuplicate.ok, true);
    assert.equal(concurrentDuplicate.requestId, created.requestId);
    requestId = created.requestId;

    const replay = await createPublicDonationRequest({
      pool: runtimePool, requestType: "sponsor_day", idempotencyKey,
      submission: requestSubmission,
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.requestId, requestId);

    await assert.rejects(() => createPublicDonationRequest({
      pool: runtimePool, requestType: "sponsor_day", idempotencyKey,
      submission: { ...requestSubmission, refundCapability: Buffer.alloc(32, 1).toString("base64url") },
    }), /Donation idempotency key was reused with different request details/);

    await assert.rejects(() => createPublicDonationRequest({
      pool: runtimePool,
      requestType: "sponsor_day",
      idempotencyKey: randomUUID(),
      submission: {
        ok: true,
        refundCapability: Buffer.alloc(32).toString("base64url"),
        request: {
          sponsorshipDate: "2027-01-11", donorName: "CI Tamper Attempt",
          amountPaise: 99, currency: "INR", privacyNoticeAccepted: true,
          policyVersion: "ci-policy-1", privacyNoticeVersion: "ci-privacy-1",
          retentionScheduleId: "ci-retention-1",
          retentionEffectiveAt: "2026-12-28T00:00:00.000Z",
        },
        consentEvents: [],
      },
    }), /Sponsor-a-Day request does not match active policy/);
    const storedCapability = await pool.query("SELECT capability_hash FROM private.pfa_donor_refund_capabilities WHERE request_type = 'sponsor_day' AND request_id = $1", [requestId]);
    assert.equal(storedCapability.rowCount, 1);
    assert.equal(storedCapability.rows[0].capability_hash, createHash("sha256").update(Buffer.alloc(32)).digest("hex"));
    const stored = await pool.query(
      "SELECT amount_paise, currency, privacy_notice_version, privacy_notice_accepted_at FROM public.sponsor_day_requests WHERE id = $1",
      [requestId],
    );
    assert.equal(Number(stored.rows[0].amount_paise), 250000);
    assert.equal(stored.rows[0].currency, "INR");
    assert.equal(stored.rows[0].privacy_notice_version, "ci-privacy-1");
    assert.ok(stored.rows[0].privacy_notice_accepted_at);
    const consent = await pool.query(
      "SELECT purpose, channel, consented, policy_version, wording_version FROM public.communication_consents WHERE sponsor_day_request_id = $1",
      [requestId],
    );
    assert.deepEqual(consent.rows[0], {
      purpose: "receipt", channel: "email", consented: true,
      policy_version: "ci-policy-1", wording_version: "ci-receipt-v1",
    });
    const audit = await pool.query(
      "SELECT action, entity_type, after_snapshot FROM public.admin_audit_log WHERE entity_id = $1",
      [requestId],
    );
    assert.equal(audit.rows[0].action, "public_donation_request_created");
    assert.equal(audit.rows[0].after_snapshot.privacy_notice_version, "ci-privacy-1");
  } finally {
    if (requestId) {
      await pool.query("DELETE FROM private.pfa_donor_refund_capabilities WHERE request_id = $1", [requestId]).catch(() => {});
      await pool.query("DELETE FROM private.pfa_public_donation_request_idempotency WHERE request_id = $1", [requestId]).catch(() => {});
      await pool.query("DELETE FROM public.communication_consents WHERE sponsor_day_request_id = $1", [requestId]).catch(() => {});
      await pool.query("DELETE FROM public.admin_audit_log WHERE entity_id = $1", [requestId]).catch(() => {});
      await pool.query("DELETE FROM public.sponsor_day_requests WHERE id = $1", [requestId]).catch(() => {});
    }
    await pool.query("DELETE FROM private.pfa_donation_policy_versions WHERE policy_version = $1", ["ci-policy-1"]).catch(() => {});
    await pool.end();
  }
});
