WITH input AS (
  SELECT :status::text AS status
)
INSERT INTO public.notification_campaigns (
  owner_org, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, created_by
)
SELECT
  :ownerOrg::uuid,
  :appId,
  :name,
  :kind,
  input.status,
  :audience::jsonb,
  :payload::jsonb,
  :scheduledAt::nullable(timestamptz),
  CASE WHEN input.status = 'queued' THEN now() ELSE NULL END,
  :createdBy::nullable(uuid)
FROM input
RETURNING id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters
