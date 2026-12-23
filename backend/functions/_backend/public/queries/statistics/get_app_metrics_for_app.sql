SELECT *
FROM public.get_app_metrics(p_org_id => :orgId::uuid, p_app_id => :appId::varchar, p_start_date => :startDate::date, p_end_date => :endDate::date)
ORDER BY app_id ASC, date ASC
