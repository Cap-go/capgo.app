WITH params AS (
  SELECT
    :appVersions::jsonb AS app_versions,
    :ownerOrg::uuid AS owner_org,
    :appId::text AS app_id,
    :userId::uuid AS user_id
),
raw_input AS (
  SELECT version_data.*
  FROM params,
  jsonb_to_recordset(params.app_versions) AS version_data(
    name text,
    created_at timestamptz,
    comment text,
    link text,
    manifest_count int,
    manifest jsonb,
    native_packages jsonb
  )
),
input AS (
  SELECT
    raw_input.name,
    raw_input.created_at,
    raw_input.comment,
    raw_input.link,
    raw_input.manifest_count,
    ARRAY(
      SELECT ROW(manifest_entry.file_name, manifest_entry.s3_path, manifest_entry.file_hash)::public.manifest_entry
      FROM jsonb_to_recordset(raw_input.manifest) AS manifest_entry(
        file_name text,
        s3_path text,
        file_hash text
      )
    ) AS manifest,
    ARRAY(
      SELECT native_package.value::jsonb
      FROM jsonb_array_elements(raw_input.native_packages) AS native_package(value)
    ) AS native_packages
  FROM raw_input
),
inserted AS (
  INSERT INTO public.app_versions (
    owner_org,
    deleted,
    name,
    app_id,
    created_at,
    comment,
    link,
    user_id,
    manifest,
    manifest_count,
    native_packages
  )
  SELECT
    params.owner_org,
    false,
    input.name,
    params.app_id,
    input.created_at,
    input.comment,
    input.link,
    params.user_id,
    input.manifest,
    input.manifest_count,
    input.native_packages
  FROM input
  CROSS JOIN params
  ON CONFLICT (name, app_id) DO NOTHING
  RETURNING id, name
)
SELECT
  app_versions.id,
  app_versions.name,
  (
    app_versions.owner_org = params.owner_org
    AND app_versions.user_id = params.user_id
    AND app_versions.deleted IS FALSE
    AND app_versions.storage_provider = 'r2'
    AND app_versions.r2_path IS NULL
    AND app_versions.checksum IS NULL
    AND app_versions.session_key IS NULL
    AND app_versions.external_url IS NULL
    AND app_versions.comment IS NOT DISTINCT FROM input.comment
    AND app_versions.link IS NOT DISTINCT FROM input.link
    AND app_versions.manifest_count = input.manifest_count
  ) AS is_demo_shape
FROM input
CROSS JOIN params
INNER JOIN public.app_versions
  ON app_versions.app_id = params.app_id
  AND app_versions.name = input.name
ORDER BY input.name
