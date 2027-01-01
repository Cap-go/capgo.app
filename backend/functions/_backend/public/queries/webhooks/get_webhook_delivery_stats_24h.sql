SELECT
  count(*) FILTER (WHERE status = 'success')::int AS success,
  count(*) FILTER (WHERE status = 'failed')::int AS failed,
  count(*) FILTER (WHERE status = 'pending')::int AS pending
FROM (
  SELECT status
  FROM public.webhook_deliveries
  WHERE webhook_id = :webhookId
    AND created_at >= :since::timestamptz
  ORDER BY created_at DESC
  LIMIT 1000
) recent
