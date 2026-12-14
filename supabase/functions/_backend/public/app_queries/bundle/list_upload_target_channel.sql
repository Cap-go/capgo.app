SELECT id, public, version, rollout_version, rollout_enabled, rollout_percentage_bps
FROM public.channels
WHERE app_id = :appId AND name = :channel
LIMIT 2
