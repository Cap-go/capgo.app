INSERT INTO public.daily_mau (app_id, date, mau)
SELECT
    r.app_id,
    r.date,
    r.mau
FROM
    pg_catalog.jsonb_to_recordset(:rows::jsonb)
        AS r (
            app_id varchar,
            date date,
            mau bigint
        )
WHERE
    NOT EXISTS (
        SELECT 1
        FROM public.daily_mau AS d
        WHERE
            d.app_id = r.app_id
            AND d.date = r.date
            AND d.mau IS NOT DISTINCT FROM r.mau
    )
ON CONFLICT (
    app_id, date) DO UPDATE SET mau = excluded.mau
WHERE public.daily_mau.mau IS DISTINCT FROM excluded.mau
