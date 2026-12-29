-- Atomic order lifecycle functions under the restricted runtime role.
-- Disposable PostgreSQL 17 only; no live PFA data or Razorpay calls.

INSERT INTO public.sponsor_day_requests
  (id,sponsorship_date,donor_name,dedication_category,amount_paise,currency)
VALUES
  ('22222222-2222-4222-8222-222222222222',DATE '2027-02-01',
   'Order Function CI','general',25000,'INR'),
  ('33333333-3333-4333-8333-333333333333',DATE '2027-02-02',
   'Order Function CI 2','general',30000,'INR');

SET ROLE pfa_payment_runtime;

SELECT private.pfa_claim_razorpay_order_attempt(
  'sponsor_day','22222222-2222-4222-8222-222222222222',
  decode(repeat('b',64),'hex'),100
) AS claim_result \gset
SELECT 1 / CASE WHEN :'claim_result'::jsonb->>'action'='claimed' THEN 1 ELSE 0 END
  AS claim_action_assertion;
SELECT (:'claim_result'::jsonb->>'attemptId') AS attempt_id \gset
SELECT (:'claim_result'::jsonb->>'paymentTransactionId') AS payment_id \gset

-- Same idempotency key/request must not create another ledger or attempt.
SELECT private.pfa_claim_razorpay_order_attempt(
  'sponsor_day','22222222-2222-4222-8222-222222222222',
  decode(repeat('b',64),'hex'),100
) AS replay_result \gset
SELECT 1 / CASE WHEN :'replay_result'::jsonb->>'action'='reconcile_or_wait'
  AND :'replay_result'::jsonb->>'attemptId' = :'attempt_id'
  THEN 1 ELSE 0 END AS idempotent_replay_assertion;

-- Reusing a key against another request is rejected.
SELECT private.pfa_claim_razorpay_order_attempt(
  'sponsor_day','33333333-3333-4333-8333-333333333333',
  decode(repeat('b',64),'hex'),100
) AS conflict_result \gset
SELECT 1 / CASE WHEN :'conflict_result'::jsonb->>'action'='conflict'
  THEN 1 ELSE 0 END AS cross_request_key_assertion;

-- A second key cannot create another active attempt for the same request.
SELECT private.pfa_claim_razorpay_order_attempt(
  'sponsor_day','22222222-2222-4222-8222-222222222222',
  decode(repeat('c',64),'hex'),100
) AS active_result \gset
SELECT 1 / CASE WHEN :'active_result'::jsonb->>'action'='reconcile_or_wait'
  AND :'active_result'::jsonb->>'attemptId' = :'attempt_id'
  THEN 1 ELSE 0 END AS active_attempt_assertion;

SELECT private.pfa_mark_razorpay_order_reconciliation_required(
  :'attempt_id'::uuid,'ci_uncertain'
) AS marked_result \gset
SELECT 1 / CASE WHEN :'marked_result'::jsonb->>'action'='marked'
  THEN 1 ELSE 0 END AS mark_reconciliation_assertion;

SELECT private.pfa_attach_razorpay_order(
  :'attempt_id'::uuid,'order_ci_function_001'
) AS attached_result \gset
SELECT 1 / CASE WHEN :'attached_result'::jsonb->>'action'='order_ready'
  AND :'attached_result'::jsonb->>'orderId'='order_ci_function_001'
  THEN 1 ELSE 0 END AS attach_order_assertion;

-- Repeated attachment is idempotent.
SELECT private.pfa_attach_razorpay_order(
  :'attempt_id'::uuid,'order_ci_function_001'
) AS attach_replay_result \gset
SELECT 1 / CASE WHEN :'attach_replay_result'::jsonb->>'action'='order_ready'
  THEN 1 ELSE 0 END AS attach_replay_assertion;

RESET ROLE;

SELECT 1 / CASE WHEN (
  SELECT count(*)=1 FROM public.payment_order_attempts
   WHERE id=:'attempt_id'::uuid
     AND state='created'
     AND provider_order_id='order_ci_function_001'
) THEN 1 ELSE 0 END AS one_attempt_assertion;

SELECT 1 / CASE WHEN (
  SELECT count(*)=1 FROM public.payment_transactions
   WHERE id=:'payment_id'::uuid
     AND amount_paise=25000 AND currency='INR'
     AND gateway='razorpay' AND status='created'
) THEN 1 ELSE 0 END AS one_payment_ledger_assertion;

SELECT 'PFA atomic order lifecycle functions passed' AS result;
