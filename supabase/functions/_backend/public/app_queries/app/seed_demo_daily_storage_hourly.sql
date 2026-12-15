INSERT INTO public.daily_storage_hourly (app_id, owner_org, cycle_start, date, storage_byte_hours)
SELECT :appId::text, :ownerOrg::uuid, date, date, storage_byte_hours
FROM jsonb_to_recordset(:dailyStorageRows::jsonb) AS daily_data(date date, storage_byte_hours double precision)
ON CONFLICT DO NOTHING
