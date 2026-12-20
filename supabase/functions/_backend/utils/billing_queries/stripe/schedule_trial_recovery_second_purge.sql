UPDATE public.trial_schedule_recovery
SET activation = (activation - 'purgedThrough') || jsonb_build_object('purgeAfter', :purgeAfter::bigint),
    retry_at = pg_catalog.now() + interval '90 seconds'
WHERE customer_id = :customerId AND activation->>'scheduleId' = :scheduleId
