SELECT *
FROM public.get_app_metrics(org_id => :orgId::uuid, start_date => :startDate::date, end_date => :endDate::date)
ORDER BY app_id ASC, date ASC
