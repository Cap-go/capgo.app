UPDATE public.trial_schedule_recovery
SET activation = jsonb_set(activation, '{purgedThrough}', to_jsonb(:cursor::text))
WHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId
  AND (activation ? 'purgeAfter') = :hasPurgeAfter::boolean
RETURNING customer_id
