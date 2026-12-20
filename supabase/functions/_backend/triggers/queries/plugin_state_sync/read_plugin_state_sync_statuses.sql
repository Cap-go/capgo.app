SELECT app.app_id,
  EXISTS (SELECT 1 FROM public.plugin_state_sync_apps s WHERE s.app_id = app.app_id AND s.full_synced_at IS NOT NULL) AS fully_synced,
  EXISTS (SELECT 1 FROM public.plugin_state_sync_pending p WHERE p.app_id = app.app_id AND p.kind = 'full') AS pending_full,
  EXISTS (SELECT 1 FROM public.plugin_state_sync_failed f WHERE f.app_id = app.app_id AND f.kind = 'full') AS archived_full
FROM pg_catalog.unnest(:appIds::text[]) AS app(app_id)
