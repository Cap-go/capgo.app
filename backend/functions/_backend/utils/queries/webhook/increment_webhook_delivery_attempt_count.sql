WITH claimed AS (
  UPDATE public.webhook_deliveries
  SET attempt_count = attempt_count + 1,
      status = 'pending',
      completed_at = NULL,
      response_status = NULL,
      response_body = NULL,
      response_headers = NULL,
      duration_ms = NULL,
      next_retry_at = clock_timestamp() + make_interval(secs => :claimLeaseSeconds::integer)
  WHERE id = :deliveryId
    AND (
      status = 'pending'
      OR (
        :allowLegacyFailedRetry::boolean
        AND status = 'failed'
        AND duration_ms IS NOT NULL
        AND attempt_count > 0
        AND event_type <> 'test.ping'
        AND response_status IS DISTINCT FROM 410
        AND EXISTS (
          SELECT 1
          FROM public.webhooks AS w
          WHERE w.id = public.webhook_deliveries.webhook_id
            AND w.enabled = true
        )
      )
    )
    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)
    AND (next_retry_at IS NULL OR next_retry_at <= now())
    AND (
      :forAttempt::nullable(int4) IS NULL
      OR :forAttempt::nullable(int4) = attempt_count + 1
      OR (completed_at IS NULL AND attempt_count > 0 AND :forAttempt::nullable(int4) <= attempt_count)
    )
    -- UPDATE can evaluate its target list before waiting on a row lock.
    -- Lock the source and delivery before starting the outbound lease.
    AND id = (
      SELECT d.id FROM public.webhook_deliveries AS d
      WHERE d.id = :deliveryId
        AND (:messageId::nullable(text) IS NULL OR EXISTS (
          SELECT 1 FROM pgmq.q_webhook_delivery AS source
          WHERE source.msg_id = :messageId::nullable(text)::bigint
          FOR UPDATE
        ))
      FOR UPDATE OF d
    )
  RETURNING attempt_count, next_retry_at::text AS lease_deadline
), owner AS (
  -- A later read of this message can exhaust its queue budget while the
  -- holder is still working. A different message must not expire this lease.
  UPDATE pgmq.q_webhook_delivery AS q
  SET headers = COALESCE(q.headers, '{}'::jsonb) || jsonb_build_object(
    'webhook_claim_deadline', claimed.lease_deadline,
    'webhook_claim_attempt', claimed.attempt_count
  )
  FROM claimed
  WHERE q.msg_id = :messageId::nullable(text)::bigint
), restored AS (
  UPDATE public.webhook_deliveries
  SET status = 'pending', completed_at = COALESCE(completed_at, now())
  WHERE id = :deliveryId
    AND :allowLegacyFailedRetry::boolean
    AND status = 'failed'
    AND duration_ms IS NOT NULL
    AND next_retry_at > now()
    AND attempt_count > 0
    AND attempt_count < LEAST(COALESCE(NULLIF(max_attempts, 0), 5), 5)
    AND event_type <> 'test.ping'
    AND response_status IS DISTINCT FROM 410
    AND EXISTS (
      SELECT 1 FROM public.webhooks AS w
      WHERE w.id = public.webhook_deliveries.webhook_id AND w.enabled
    )
)
SELECT attempt_count, lease_deadline FROM claimed LIMIT 1
