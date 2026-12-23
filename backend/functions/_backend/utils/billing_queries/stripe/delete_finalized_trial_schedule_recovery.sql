DELETE FROM public.trial_schedule_recovery
WHERE customer_id = :customerId
  AND activation->>'scheduleId' = :scheduleId
  AND activation ? 'purgeAfter'
