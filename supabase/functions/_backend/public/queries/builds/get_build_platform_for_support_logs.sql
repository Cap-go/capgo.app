WITH input AS (
  SELECT :appId::nullable(text) AS app_id
)
SELECT platform
FROM public.build_requests, input
WHERE builder_job_id = :jobId
  AND requested_by = :userId
  AND (input.app_id IS NULL OR public.build_requests.app_id = input.app_id)
LIMIT 2
