-- Test-only least-privilege policy fixture for CI.
-- These grants/policies are NOT an approved PFA production permission model.
-- They exist only to test whether the current invoker-rights triggers and
-- claim workflow can function with a non-owner, NO-BYPASSRLS database role.

GRANT USAGE ON SCHEMA public TO pfa_payment_runtime;

GRANT SELECT (id, amount_paise, currency),
      UPDATE (payment_status)
ON public.sponsor_day_requests TO pfa_payment_runtime;
CREATE POLICY ci_runtime_sponsor_select ON public.sponsor_day_requests
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_sponsor_update ON public.sponsor_day_requests
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT SELECT (id, amount_paise, currency),
      UPDATE (payment_status)
ON public.flexible_donation_requests TO pfa_payment_runtime;
CREATE POLICY ci_runtime_donation_select ON public.flexible_donation_requests
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_donation_update ON public.flexible_donation_requests
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT SELECT (id, sponsor_day_request_id, flexible_donation_request_id,
              amount_paise, currency, status, payment_method)
ON public.payment_transactions TO pfa_payment_runtime;
GRANT INSERT (sponsor_day_request_id, flexible_donation_request_id, gateway,
              amount_paise, currency, status, payment_method)
ON public.payment_transactions TO pfa_payment_runtime;
-- SELECT ... FOR SHARE in the idempotency integrity trigger requires UPDATE
-- privilege on at least one column; gateway_order_id is the narrow lock token.
GRANT UPDATE (gateway_order_id)
ON public.payment_transactions TO pfa_payment_runtime;
CREATE POLICY ci_runtime_payment_select ON public.payment_transactions
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_payment_insert ON public.payment_transactions
  FOR INSERT TO pfa_payment_runtime WITH CHECK (true);
CREATE POLICY ci_runtime_payment_update ON public.payment_transactions
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT SELECT (id, request_type, request_id, idempotency_key_hash,
              payment_transaction_id, amount_paise, currency, provider_order_id,
              provider_receipt, state)
ON public.payment_order_attempts TO pfa_payment_runtime;
GRANT INSERT (request_type, request_id, idempotency_key_hash,
              payment_transaction_id, amount_paise, currency, provider_receipt, state)
ON public.payment_order_attempts TO pfa_payment_runtime;
GRANT UPDATE (state)
ON public.payment_order_attempts TO pfa_payment_runtime;
CREATE POLICY ci_runtime_attempt_select ON public.payment_order_attempts
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_attempt_insert ON public.payment_order_attempts
  FOR INSERT TO pfa_payment_runtime WITH CHECK (true);
CREATE POLICY ci_runtime_attempt_update ON public.payment_order_attempts
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

-- Provider-order persistence/recovery operations (CI only).
GRANT SELECT (id, state, provider_order_id, payment_transaction_id, request_type, request_id, amount_paise, currency, provider_receipt, last_error_code),
      UPDATE (provider_order_id, state, reconciled_at, last_error_code, updated_at)
ON public.payment_order_attempts TO pfa_payment_runtime;
CREATE POLICY ci_runtime_attempt_provider_select ON public.payment_order_attempts
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_attempt_provider_update ON public.payment_order_attempts
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT SELECT (id, gateway, status, gateway_order_id),
      UPDATE (gateway_order_id, status)
ON public.payment_transactions TO pfa_payment_runtime;
CREATE POLICY ci_runtime_payment_provider_select ON public.payment_transactions
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_payment_provider_update ON public.payment_transactions
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

-- Webhook processor permissions (CI-only; NOT production grants).
GRANT SELECT (id, amount_paise, currency, status, gateway, gateway_order_id),
      UPDATE (gateway_payment_id, gateway_event_id, status, verification_source, verified_at)
ON public.payment_transactions TO pfa_payment_runtime;
CREATE POLICY ci_runtime_payment_webhook_select ON public.payment_transactions
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_payment_webhook_update ON public.payment_transactions
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT INSERT (provider, provider_event_id, event_type, signature_valid, processing_status, payload_redacted),
      SELECT (id, provider, provider_event_id, signature_valid, processing_status, payload_redacted),
      UPDATE (processing_status, processed_at, payload_redacted)
ON public.webhook_events TO pfa_payment_runtime;
CREATE POLICY ci_runtime_webhook_insert ON public.webhook_events
  FOR INSERT TO pfa_payment_runtime WITH CHECK (true);
CREATE POLICY ci_runtime_webhook_select ON public.webhook_events
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_webhook_update ON public.webhook_events
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);

GRANT SELECT (payment_transaction_id, provider_order_id, state),
      UPDATE (state, reconciled_at, updated_at)
ON public.payment_order_attempts TO pfa_payment_runtime;
CREATE POLICY ci_runtime_attempt_webhook_select ON public.payment_order_attempts
  FOR SELECT TO pfa_payment_runtime USING (true);
CREATE POLICY ci_runtime_attempt_webhook_update ON public.payment_order_attempts
  FOR UPDATE TO pfa_payment_runtime USING (true) WITH CHECK (true);
