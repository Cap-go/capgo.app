SELECT app.app_id, app.owner_org, app.name AS app_name, org.name AS org_name
FROM public.apps AS app
JOIN public.orgs AS org ON org.id = app.owner_org
WHERE app.app_id = ANY(:appIds::varchar[])
