WITH updated AS (
  UPDATE public.webhook_deliveries
  SET status = :status,
      response_status = :responseStatus::nullable(int4),
      response_body = :responseBody::nullable(text),
      completed_at = :completedAt::timestamptz,
      duration_ms = :durationMs,
      next_retry_at = CASE
        WHEN :retryDelaySeconds::nullable(int4) IS NULL THEN NULL
        ELSE now() + make_interval(secs => :retryDelaySeconds::nullable(int4))
      END
  WHERE id = :deliveryId
    AND status = 'pending'
    AND attempt_count = :attemptCount
    AND completed_at IS NULL
    AND next_retry_at = :leaseDeadline::text::timestamptz
  RETURNING id, next_retry_at
)
SELECT
  COALESCE(EXISTS(SELECT 1 FROM updated), false) AS applied,
  COALESCE(
    NOT EXISTS(SELECT 1 FROM updated)
      AND d.status = :status
      AND d.attempt_count = :attemptCount
      AND d.completed_at = :completedAt::timestamptz,
    false
  ) AS already_committed,
  CASE
    WHEN EXISTS(SELECT 1 FROM updated) THEN (SELECT u.next_retry_at FROM updated AS u LIMIT 1)
    ELSE d.next_retry_at
  END AS next_retry_at
FROM public.webhook_deliveries AS d
WHERE d.id = :deliveryId
LIMIT 1
