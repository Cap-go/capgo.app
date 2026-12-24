WITH params AS (
  SELECT
    :deviceRows::jsonb AS device_rows,
    :appId::text AS app_id
),
input AS (
  SELECT device_data.*
  FROM params,
  jsonb_to_recordset(params.device_rows) AS device_data(
    device_id text,
    platform text,
    plugin_version text,
    version_name text,
    version_build text,
    os_version text,
    is_emulator boolean,
    is_prod boolean,
    updated_at timestamptz
  )
)
INSERT INTO public.devices (
  app_id,
  device_id,
  platform,
  plugin_version,
  version,
  version_name,
  version_build,
  os_version,
  is_emulator,
  is_prod,
  updated_at
)
SELECT
  params.app_id,
  input.device_id,
  input.platform::public.platform_os,
  input.plugin_version,
  app_versions.id,
  input.version_name,
  input.version_build,
  input.os_version,
  input.is_emulator,
  input.is_prod,
  input.updated_at
FROM input
CROSS JOIN params
INNER JOIN public.app_versions
  ON app_versions.app_id = params.app_id
  AND app_versions.name = input.version_name
RETURNING id
