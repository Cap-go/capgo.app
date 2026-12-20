INSERT INTO public.processed_stripe_events (
  event_id,
  customer_id,
  date_id
)
VALUES (:eventId, :customerId, :dateId)
ON CONFLICT (event_id) DO NOTHING
RETURNING 1 AS ok
