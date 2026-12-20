WITH params AS (
  SELECT
    :deployRows::jsonb AS deploy_rows,
    :appId::text AS app_id,
    :userId::uuid AS user_id,
    :ownerOrg::uuid AS owner_org
),
input AS (
  SELECT deploy_data.*
  FROM params,
  jsonb_to_recordset(params.deploy_rows) AS deploy_data(
    channel_name text,
    version_name text,
    created_at timestamptz,
    deployed_at timestamptz
  )
)
INSERT INTO public.deploy_history (
  app_id,
  channel_id,
  version_id,
  created_by,
  owner_org,
  created_at,
  deployed_at
)
SELECT
  params.app_id,
  channels.id,
  app_versions.id,
  params.user_id,
  params.owner_org,
  input.created_at,
  input.deployed_at
FROM input
CROSS JOIN params
INNER JOIN public.channels
  ON channels.app_id = params.app_id
  AND channels.name = input.channel_name
INNER JOIN public.app_versions
  ON app_versions.app_id = params.app_id
  AND app_versions.name = input.version_name
RETURNING id
