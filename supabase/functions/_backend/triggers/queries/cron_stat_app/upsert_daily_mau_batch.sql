INSERT INTO public.daily_mau ("app_id", "date", "mau")
SELECT r."app_id", r."date", r."mau"
FROM pg_catalog.jsonb_to_recordset(:rows::jsonb) AS r("app_id" varchar, "date" date, "mau" bigint)
ON CONFLICT ("app_id", "date") DO UPDATE SET "mau" = EXCLUDED."mau"
