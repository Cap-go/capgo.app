UPDATE public.webhook_deliveries
SET status = 'pending',
    attempt_count = 0,
    response_status = NULL,
    response_body = NULL,
    completed_at = NULL,
    duration_ms = NULL,
    next_retry_at = NULL
WHERE id = :deliveryId AND org_id = :orgId AND status = 'failed'
RETURNING id
