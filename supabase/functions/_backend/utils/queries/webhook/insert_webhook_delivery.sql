INSERT INTO public.webhook_deliveries (webhook_id, org_id, audit_log_id, event_type, request_payload, delivery_version, status)
VALUES (:webhookId, :orgId, :auditLogId::nullable(int8), :eventType, :requestPayload::jsonb, :deliveryVersion, 'pending')
RETURNING *
