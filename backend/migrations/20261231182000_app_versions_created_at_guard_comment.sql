COMMENT ON FUNCTION public.guard_app_versions_created_at() IS
'For API clients, sets app_versions.created_at on insert, ignores client-supplied changes on update, and rejects updates that clear it.';
