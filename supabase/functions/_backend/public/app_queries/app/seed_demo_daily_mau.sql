INSERT INTO public.daily_mau (app_id, date, mau)
SELECT :appId::text, date, mau
FROM jsonb_to_recordset(:dailyMauRows::jsonb) AS daily_data(date date, mau bigint)
ON CONFLICT (app_id, date) DO NOTHING
