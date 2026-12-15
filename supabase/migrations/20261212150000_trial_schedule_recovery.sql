-- The webhook may arrive after recovery has finished. Retain only proof of
-- the activation outcome, never addresses or the notification payload.
CREATE TABLE public.trial_activation_receipts (
  attempt_id uuid PRIMARY KEY,
  customer_id text NOT NULL,
  billing_account text NOT NULL CHECK (billing_account IN ('ee', 'us')),
  committed boolean NOT NULL DEFAULT true,
  org_id uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  retry_at timestamptz CHECK (NOT committed OR deleted_at IS NOT NULL OR retry_at IS NULL),
  CHECK (NOT committed OR (org_id IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX trial_activation_receipts_org ON public.trial_activation_receipts (org_id);

-- The FK runs in the deletion transaction, even if the async deletion handler
-- never reaches Stripe. Keep the receipt and its original billing account.
CREATE FUNCTION public.mark_deleted_trial_receipt() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.deleted_at := pg_catalog.clock_timestamp();
  NEW.retry_at := pg_catalog.now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_deleted_trial_receipt() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER mark_deleted_trial_receipt BEFORE UPDATE OF org_id ON public.trial_activation_receipts
FOR EACH ROW WHEN (OLD.org_id IS NOT NULL AND NEW.org_id IS NULL)
EXECUTE FUNCTION public.mark_deleted_trial_receipt();

CREATE INDEX trial_activation_receipts_customer ON public.trial_activation_receipts (customer_id);
CREATE INDEX trial_activation_receipts_due ON public.trial_activation_receipts (retry_at, customer_id) WHERE retry_at IS NOT NULL;
ALTER TABLE public.trial_activation_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_direct_access ON public.trial_activation_receipts
  AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE ALL ON public.trial_activation_receipts FROM PUBLIC, anon, authenticated;
GRANT UPDATE (retry_at) ON public.trial_activation_receipts TO service_role;
GRANT SELECT, INSERT ON public.trial_activation_receipts TO service_role;

-- A schedule can outlive a failed activation and its five queue attempts.
-- Keep one recovery record per customer until Stripe reconciliation succeeds.
CREATE TABLE public.trial_schedule_recovery (
  customer_id text PRIMARY KEY,
  attempt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  billing_account text NOT NULL CHECK (billing_account IN ('ee', 'us')),
  -- Only populated by the same statement that commits trial access.
  activation jsonb,
  -- A timed-out Stripe create may still complete after the initial sync.
  verify_empty_after timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '15 minutes'),
  retry_at timestamptz NOT NULL DEFAULT (pg_catalog.now() + interval '15 minutes')
);
ALTER TABLE public.trial_schedule_recovery ENABLE ROW LEVEL SECURITY;
CREATE POLICY deny_direct_access ON public.trial_schedule_recovery
  AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false);
REVOKE ALL ON public.trial_schedule_recovery FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trial_schedule_recovery TO service_role;
CREATE INDEX trial_schedule_recovery_due ON public.trial_schedule_recovery (retry_at, customer_id);

CREATE FUNCTION public.sweep_trial_schedule_recovery() RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  customer text;
  late_attempt record;
BEGIN
  FOR customer IN
    SELECT r.customer_id FROM public.trial_schedule_recovery AS r
    WHERE r.retry_at <= pg_catalog.now()
    ORDER BY r.retry_at, r.customer_id
    LIMIT 20 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.wake_sync_trial_plan_schedule(customer, NULL);
    UPDATE public.trial_schedule_recovery
    SET retry_at = pg_catalog.now() + interval '15 minutes'
    WHERE customer_id = customer;
  END LOOP;
  -- Late events must remain retryable independently of newer activations.
  FOR late_attempt IN
    SELECT r.customer_id, r.attempt_id FROM public.trial_activation_receipts AS r
    WHERE r.retry_at <= pg_catalog.now()
    ORDER BY r.retry_at, r.customer_id
    LIMIT 20 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.wake_sync_trial_plan_schedule(late_attempt.customer_id, NULL);
    UPDATE public.trial_activation_receipts
    SET retry_at = pg_catalog.now() + interval '15 minutes'
    WHERE attempt_id = late_attempt.attempt_id;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.sweep_trial_schedule_recovery() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_trial_schedule_recovery() TO service_role;

INSERT INTO public.cron_tasks (name, description, task_type, target, minute_interval)
VALUES ('sweep_trial_schedule_recovery', 'Reconcile interrupted card trial activations', 'function', 'public.sweep_trial_schedule_recovery()', 5);
