UPDATE public.build_requests
SET
  status = CASE
    WHEN status = 'pending' THEN 'starting'
    ELSE status
  END,
  updated_at = now()
WHERE id = :buildRequestId::uuid
  AND owner_org = :orgId
  AND app_id = :appId
  AND builder_job_id = :jobId
  AND NOT (status = ANY(:terminalStatuses::varchar[]))
RETURNING status
