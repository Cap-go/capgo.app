SELECT state.app_id
FROM public.app_onboarding state
WHERE state.app_id = ANY(:appIds::varchar[])
  AND (state.refreshed_at IS NULL OR state.refreshed_at < :queuedAt::timestamptz)
ORDER BY state.app_id
