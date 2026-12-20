WITH input AS (
  SELECT *
  FROM jsonb_to_recordset(:buildRows::jsonb) AS build_data(
    id uuid,
    platform text,
    requested_by uuid,
    status text,
    build_mode text,
    build_config jsonb,
    builder_job_id text,
    runner_wait_seconds bigint,
    created_at timestamptz,
    upload_expires_at timestamptz,
    upload_path text,
    upload_session_key text,
    upload_url text
  )
)
INSERT INTO public.build_requests (
  id,
  app_id,
  owner_org,
  platform,
  requested_by,
  status,
  build_mode,
  build_config,
  builder_job_id,
  runner_wait_seconds,
  created_at,
  upload_expires_at,
  upload_path,
  upload_session_key,
  upload_url
)
SELECT
  input.id,
  :appId::text,
  :ownerOrg::uuid,
  input.platform,
  input.requested_by,
  input.status,
  input.build_mode,
  input.build_config,
  input.builder_job_id,
  input.runner_wait_seconds,
  input.created_at,
  input.upload_expires_at,
  input.upload_path,
  input.upload_session_key,
  input.upload_url
FROM input
RETURNING id
