INSERT INTO public.app_onboarding (app_id)
SELECT app_id FROM public.apps
WHERE app_id = ANY(:appIds::varchar[])
ON CONFLICT (app_id) DO NOTHING
