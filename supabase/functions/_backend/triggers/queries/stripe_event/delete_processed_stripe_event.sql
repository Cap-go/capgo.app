DELETE FROM public.processed_stripe_events
WHERE event_id = :eventId
