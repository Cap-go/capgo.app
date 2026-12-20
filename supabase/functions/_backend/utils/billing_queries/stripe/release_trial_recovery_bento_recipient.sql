WITH input AS (
  SELECT :recipient::text AS recipient
)
UPDATE public.trial_schedule_recovery
SET activation = jsonb_set(activation, '{claimed}', (activation->'claimed') - input.recipient)
FROM input
WHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId AND activation->'claimed'->>input.recipient = :token
