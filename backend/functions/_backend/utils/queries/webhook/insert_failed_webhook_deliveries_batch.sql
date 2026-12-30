WITH input AS (
  SELECT
    :eventType::text AS event_type,
    :requestPayload::jsonb AS request_payload,
    :auditLogId::nullable(int8) AS audit_log_id,
    :completedAt::timestamptz AS completed_at
)
INSERT INTO public.webhook_deliveries (
  webhook_id,
  org_id,
  audit_log_id,
  event_type,
  request_payload,
  delivery_version,
  status,
  response_status,
  response_body,
  completed_at,
  duration_ms
)
SELECT
  target.webhook_id,
  target.org_id,
  input.audit_log_id,
  input.event_type,
  CASE WHEN target.delivery_version = 'standard' THEN input.request_payload ELSE input.request_payload - 'type' END,
  target.delivery_version,
  'failed',
  NULL,
  target.response_body,
  input.completed_at,
  0
FROM input
CROSS JOIN unnest(:webhookIds::uuid[], :orgIds::uuid[], :deliveryVersions::text[], :responseBodies::text[]) AS target(webhook_id, org_id, delivery_version, response_body)
JOIN public.webhooks AS webhook ON webhook.id = target.webhook_id
FOR KEY SHARE OF webhook
RETURNING id, webhook_id
