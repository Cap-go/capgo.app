INSERT INTO
    public.daily_version (
        app_id,
        date,
        version_name,
        get,
        fail,
        install,
        uninstall
    )
SELECT
    r.app_id,
    r.date,
    r.version_name,
    r.get,
    r.fail,
    r.install,
    r.uninstall
FROM
    pg_catalog.jsonb_to_recordset(:rows::jsonb)
        AS r (
            app_id varchar,
            date date,
            version_name varchar,
            get bigint,
            fail bigint,
            install bigint,
            uninstall bigint
        )
WHERE
    NOT EXISTS (
        SELECT 1
        FROM public.daily_version AS d
        WHERE
            d.app_id = r.app_id
            AND d.date = r.date
            AND d.version_name = r.version_name
            AND (d.get, d.fail, d.install, d.uninstall)
            IS NOT DISTINCT FROM (r.get, r.fail, r.install, r.uninstall)
    )
ON CONFLICT (app_id, date, version_name) DO UPDATE SET
    get = excluded.get,
    fail = excluded.fail,
    install = excluded.install,
    uninstall = excluded.uninstall
WHERE (
    public.daily_version.get,
    public.daily_version.fail,
    public.daily_version.install,
    public.daily_version.uninstall
) IS DISTINCT FROM (
    excluded.get,
    excluded.fail,
    excluded.install,
    excluded.uninstall
)
