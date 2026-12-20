INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)
SELECT target.webhook_id, target.org_id, NULL, :eventType, :requestPayload::jsonb, :deliveryVersion, 'pending'
FROM unnest(:webhookIds::uuid[], :orgIds::uuid[]) AS target(webhook_id, org_id)
JOIN public.webhooks AS webhook ON webhook.id = target.webhook_id
RETURNING id, webhook_id
