UPDATE public.apps AS app
SET onboarding = updated.onboarding, updated_at = now()
FROM pg_catalog.jsonb_to_recordset(:updates::jsonb)
  AS updated(app_id varchar, onboarding jsonb)
WHERE app.app_id = updated.app_id
