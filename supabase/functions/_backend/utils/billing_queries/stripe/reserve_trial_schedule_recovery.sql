WITH recovery AS (
  INSERT INTO public.trial_schedule_recovery (customer_id, attempt_id, billing_account)
  VALUES (:customerId, :attemptId::uuid, :billingAccount)
  ON CONFLICT (customer_id) DO NOTHING
  RETURNING customer_id
)
SELECT customer_id, public.wake_sync_trial_plan_schedule(customer_id, NULL) FROM recovery
