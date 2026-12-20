SELECT app_id
FROM public.get_accessible_apps_for_apikey_v2(apikey => :apikey::text)
