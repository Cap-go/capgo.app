SELECT public.try_complete_pending_onboarding_if_setup_done(changed.app_id)
FROM pg_catalog.unnest(:appIds::varchar[]) AS changed(app_id)
