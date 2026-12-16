WITH params AS (
  SELECT
    :dailyVersionRows::jsonb AS daily_version_rows,
    :appId::text AS app_id
),
input AS (
  SELECT daily_data.*
  FROM params,
  jsonb_to_recordset(params.daily_version_rows) AS daily_data(
    date date,
    version_name text,
    get bigint,
    install bigint,
    fail bigint,
    uninstall bigint
  )
)
INSERT INTO public.daily_version (
  app_id,
  date,
  version_id,
  version_name,
  get,
  install,
  fail,
  uninstall
)
SELECT
  params.app_id,
  input.date,
  app_versions.id,
  input.version_name,
  input.get,
  input.install,
  input.fail,
  input.uninstall
FROM input
CROSS JOIN params
INNER JOIN public.app_versions
  ON app_versions.app_id = params.app_id
  AND app_versions.name = input.version_name
ON CONFLICT (app_id, date, version_name) DO NOTHING
