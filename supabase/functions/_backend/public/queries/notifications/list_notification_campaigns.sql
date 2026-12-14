SELECT id, created_at, updated_at, owner_org::text, app_id, name, kind, status, audience, payload, scheduled_at, queued_at, completed_at, counters
FROM public.notification_campaigns
WHERE app_id = :appId
ORDER BY created_at DESC
LIMIT 100
