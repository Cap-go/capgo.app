INSERT INTO public.daily_bandwidth ("app_id", "date", "bandwidth")
SELECT r."app_id", r."date", r."bandwidth"
FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r("app_id" varchar, "date" date, "bandwidth" bigint)
ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = GREATEST(public.daily_bandwidth."bandwidth", EXCLUDED."bandwidth")
