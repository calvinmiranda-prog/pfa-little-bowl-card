-- Disposable CI-only fixture. Never run against a PFA/Supabase project.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE public.sponsor_day_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR')
);
CREATE TABLE public.flexible_donation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR')
);
CREATE TABLE public.payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sponsor_day_request_id uuid REFERENCES public.sponsor_day_requests(id),
  flexible_donation_request_id uuid REFERENCES public.flexible_donation_requests(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  CONSTRAINT payment_exactly_one_request CHECK (
    (sponsor_day_request_id IS NOT NULL)::integer +
    (flexible_donation_request_id IS NOT NULL)::integer = 1
  )
);
