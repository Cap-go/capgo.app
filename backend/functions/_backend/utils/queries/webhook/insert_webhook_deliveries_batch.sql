WITH input AS (
  SELECT
    :eventType::text AS event_type,
    :requestPayload::jsonb AS request_payload,
    :auditLogId::nullable(int8) AS audit_log_id
)
INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)
SELECT
  target.webhook_id,
  target.org_id,
  input.audit_log_id,
  input.event_type,
  CASE WHEN target.delivery_version = 'standard' THEN input.request_payload ELSE input.request_payload - 'type' END,
  target.delivery_version,
  'pending'
FROM input
CROSS JOIN unnest(:webhookIds::uuid[], :orgIds::uuid[], :deliveryVersions::text[]) AS target(webhook_id, org_id, delivery_version)
JOIN public.webhooks AS webhook ON webhook.id = target.webhook_id
FOR KEY SHARE OF webhook
RETURNING id, webhook_id
