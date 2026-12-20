WITH input AS (
  SELECT :recipient::text AS recipient
)
UPDATE public.trial_schedule_recovery
SET activation = jsonb_set(activation, '{claimed}', COALESCE(activation->'claimed', '{}'::jsonb) || jsonb_build_object(input.recipient, :token::text))
FROM input
WHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId
  AND (activation->'claimed'->>input.recipient IS NULL OR activation->'claimed'->>input.recipient = :rejectedToken::nullable(text))
RETURNING customer_id
