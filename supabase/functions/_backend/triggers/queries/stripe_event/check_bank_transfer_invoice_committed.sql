UPDATE public.processed_stripe_events
SET customer_id = customer_id
WHERE event_id = :eventId
  AND customer_id = :customerId
RETURNING event_id
