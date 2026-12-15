SELECT id, version, rollout_version, public, paused_at
FROM public.channels
WHERE app_id = :appId AND name = :name
LIMIT 2
