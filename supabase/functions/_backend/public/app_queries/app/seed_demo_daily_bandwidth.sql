INSERT INTO public.daily_bandwidth (app_id, date, bandwidth)
SELECT :appId::text, date, bandwidth
FROM jsonb_to_recordset(:dailyBandwidthRows::jsonb) AS daily_data(date date, bandwidth bigint)
ON CONFLICT (app_id, date) DO NOTHING
