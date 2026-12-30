WITH reconciled AS (
  UPDATE public.webhook_deliveries
  SET status = 'failed',
      -- Older claims may retain the prior response. Preserve only a completed result.
      response_status = CASE WHEN completed_at IS NOT NULL THEN response_status END,
      response_body = CASE WHEN completed_at IS NOT NULL THEN response_body END,
      response_headers = CASE WHEN completed_at IS NOT NULL THEN response_headers END,
      duration_ms = CASE WHEN completed_at IS NOT NULL THEN duration_ms END,
      completed_at = COALESCE(completed_at, now()),
      next_retry_at = NULL
  WHERE id = :deliveryId
    AND status = 'pending'
    AND attempt_count >= :effectiveMaxAttempts
    AND (completed_at IS NOT NULL OR next_retry_at IS NULL OR next_retry_at <= now())
  RETURNING id
)
SELECT
  EXISTS(SELECT 1 FROM reconciled) AS reconciled,
  COALESCE(
    d.status = 'pending'
      AND d.attempt_count < :effectiveMaxAttempts
      AND (d.next_retry_at IS NULL OR d.next_retry_at <= now())
      AND (
        :forAttempt::nullable(int4) IS NULL
        OR :forAttempt::nullable(int4) = d.attempt_count + 1
        OR (d.completed_at IS NULL AND d.attempt_count > 0 AND :forAttempt::nullable(int4) <= d.attempt_count)
      ),
    false
  ) AS is_claimable_now,
  COALESCE(
    d.status = 'pending'
      AND d.completed_at IS NULL
      AND d.next_retry_at IS NOT NULL
      AND d.next_retry_at > now(),
    false
  ) AS in_flight,
  COALESCE(
    d.status = 'pending'
      AND d.attempt_count < :effectiveMaxAttempts
      AND d.completed_at IS NOT NULL
      AND d.next_retry_at IS NOT NULL
      AND d.next_retry_at > now(),
    false
  ) AS retry_scheduled,
  d.attempt_count,
  d.next_retry_at::text AS lease_deadline,
  CASE
    WHEN d.next_retry_at IS NOT NULL AND d.next_retry_at > now()
      THEN LEAST(
        (:maxRetryDelaySeconds::integer)::numeric,
        GREATEST(1::numeric, CEIL(EXTRACT(EPOCH FROM (d.next_retry_at - now()))))
      )::integer
    ELSE NULL
  END AS retry_delay_seconds,
  EXISTS (
    SELECT 1 FROM pgmq.q_webhook_delivery AS q
    WHERE q.msg_id = :messageId::nullable(text)::bigint
      AND q.headers ->> 'webhook_claim_deadline' = d.next_retry_at::text
      AND q.headers ->> 'webhook_claim_attempt' = d.attempt_count::text
  ) AS owns_claim
FROM public.webhook_deliveries AS d
WHERE d.id = :deliveryId
LIMIT 1
