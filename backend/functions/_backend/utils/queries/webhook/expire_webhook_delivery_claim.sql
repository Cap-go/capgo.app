UPDATE public.webhook_deliveries
SET status = 'failed', completed_at = now(), next_retry_at = NULL,
    duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL
WHERE id = :deliveryId
  AND webhook_id = :webhookId
  AND status = 'pending'
  AND attempt_count = :attemptCount
  AND completed_at IS NULL
  AND next_retry_at = :leaseDeadline::text::timestamptz
  AND next_retry_at <= now()
  -- Read five is dispatched. Exclude only the source that already
  -- claimed this lease, not a sibling waiting to run its final handler.
  AND NOT EXISTS (
    SELECT 1 FROM pgmq.q_webhook_delivery AS retry
    WHERE retry.message #>> '{payload,delivery_id}' = webhook_deliveries.id::text
      AND retry.message #>> '{payload,webhook_id}' = webhook_deliveries.webhook_id::text
      AND retry.message ->> 'function_name' = 'webhook_delivery'
      AND retry.message #>> '{payload,url}' IS NOT NULL
      AND (retry.read_ct < 5
           OR (retry.read_ct = 5 AND (
             retry.headers ->> 'webhook_claim_attempt' IS DISTINCT FROM webhook_deliveries.attempt_count::text
             OR retry.headers ->> 'webhook_claim_deadline' IS DISTINCT FROM webhook_deliveries.next_retry_at::text
           )))
      AND webhook_deliveries.attempt_count < LEAST(COALESCE(NULLIF(webhook_deliveries.max_attempts, 0), 5), 5)
      AND CASE
        WHEN retry.message #>> '{payload,for_attempt}' IS NULL THEN true
        WHEN pg_catalog.pg_input_is_valid(retry.message #>> '{payload,for_attempt}', 'integer') THEN
          (retry.message #>> '{payload,for_attempt}')::integer <= webhook_deliveries.attempt_count + 1
        ELSE false
      END
  )
RETURNING attempt_count
