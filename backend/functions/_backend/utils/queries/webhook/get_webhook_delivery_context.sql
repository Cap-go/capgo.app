SELECT
  d.status,
  d.attempt_count,
  d.max_attempts,
  d.delivery_version AS delivery_delivery_version,
  w.id AS webhook_id,
  w.org_id AS webhook_org_id,
  w.name AS webhook_name,
  w.url AS webhook_url,
  w.secret AS webhook_secret,
  w.delivery_version AS webhook_delivery_version,
  w.source AS webhook_source,
  o.management_email AS org_management_email
FROM public.webhook_deliveries AS d
LEFT JOIN (
  public.webhooks AS w
  INNER JOIN public.orgs AS o ON o.id = w.org_id
) ON w.id = :webhookId
WHERE d.id = :deliveryId
LIMIT 1
