UPDATE public.webhook_deliveries
SET status = :status,
    response_status = :responseStatus::nullable(int4),
    response_body = :responseBody::nullable(text),
    completed_at = :completedAt::timestamptz,
    duration_ms = :durationMs
WHERE id = :deliveryId
