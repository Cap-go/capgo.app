WITH params AS (
  SELECT
    :channelRows::jsonb AS channel_rows,
    :userId::uuid AS user_id,
    :appId::text AS app_id,
    :ownerOrg::uuid AS owner_org
),
input AS (
  SELECT channel_data.*
  FROM params,
  jsonb_to_recordset(params.channel_rows) AS channel_data(
    name text,
    public boolean,
    allow_device_self_set boolean,
    version_name text
  )
),
inserted AS (
  INSERT INTO public.channels (
    created_by,
    app_id,
    name,
    public,
    disable_auto_update_under_native,
    disable_auto_update,
    ios,
    android,
    electron,
    allow_device_self_set,
    allow_emulator,
    allow_device,
    allow_dev,
    allow_prod,
    version,
    owner_org
  )
  SELECT
    params.user_id,
    params.app_id,
    input.name,
    input.public,
    true,
    'major'::public.disable_update,
    true,
    true,
    true,
    input.allow_device_self_set,
    true,
    true,
    input.name <> 'production',
    true,
    app_versions.id,
    params.owner_org
  FROM input
  CROSS JOIN params
  INNER JOIN public.app_versions
    ON app_versions.app_id = params.app_id
    AND app_versions.name = input.version_name
  ON CONFLICT DO NOTHING
  RETURNING id, name
)
SELECT
  channels.id,
  channels.name,
  (
    channels.created_by = params.user_id
    AND channels.owner_org = params.owner_org
    AND channels.public = input.public
    AND channels.disable_auto_update_under_native IS TRUE
    AND channels.disable_auto_update = 'major'::public.disable_update
    AND channels.ios IS TRUE
    AND channels.android IS TRUE
    AND channels.electron IS TRUE
    AND channels.allow_device_self_set = input.allow_device_self_set
    AND channels.allow_emulator IS TRUE
    AND channels.allow_device IS TRUE
    AND channels.allow_dev = (input.name <> 'production')
    AND channels.allow_prod IS TRUE
    AND app_versions.name = input.version_name
  ) AS is_demo_shape
FROM input
CROSS JOIN params
INNER JOIN public.channels
  ON channels.app_id = params.app_id
  AND channels.name = input.name
INNER JOIN public.app_versions
  ON app_versions.id = channels.version
ORDER BY input.name
