UPDATE public.channels ch
SET auto_pause_last_checked_at = :checkedAt::timestamptz
FROM ROWS FROM (pg_catalog.unnest(:channelIds::bigint[]), pg_catalog.unnest(:rolloutVersions::bigint[])) AS checked(id, rollout_version)
WHERE ch.id = checked.id
  AND ch.rollout_version = checked.rollout_version
  AND ch.rollout_enabled = true
  AND ch.rollout_percentage_bps > 0
  AND ch.rollout_paused_at IS NULL
RETURNING ch.id
