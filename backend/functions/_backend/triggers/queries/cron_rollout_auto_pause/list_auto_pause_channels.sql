SELECT
  ch.id,
  ch.name,
  ch.app_id,
  ch.owner_org,
  ch.rollout_version,
  ch.auto_pause_enabled,
  ch.auto_pause_window_minutes,
  ch.auto_pause_failure_rate_bps,
  ch.auto_pause_confidence,
  ch.auto_pause_min_attempts,
  ch.auto_pause_min_failures,
  ch.auto_pause_action,
  ch.auto_pause_cooldown_minutes,
  ch.auto_pause_last_checked_at,
  ch.auto_pause_last_triggered_at,
  ch.rollout_paused_at,
  (SELECT pg_catalog.current_setting('statement_timeout') = '0'
       OR pg_catalog.current_setting('statement_timeout')::interval >= interval '15 seconds') AS can_batch_stats,
  (SELECT json_build_object('name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_version_info
FROM public.channels ch
LEFT JOIN public.channel_auto_pause_attempts attempt ON attempt.channel_id = ch.id
WHERE ch.rollout_enabled = true
  AND ch.auto_pause_enabled = true
  AND ch.rollout_percentage_bps > 0
  AND ch.rollout_version IS NOT NULL
  AND ch.rollout_paused_at IS NULL
ORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC
LIMIT :limit
