SELECT apps.owner_org, apps.id, apps.created_at, pg_catalog.to_jsonb(apps.transfer_history) AS transfer_history
FROM public.apps
WHERE apps.app_id = :appId
LIMIT 2
