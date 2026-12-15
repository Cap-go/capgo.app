SELECT builder_job_id, platform
FROM public.build_requests
WHERE app_id = :appId
  AND owner_org = :ownerOrg
  AND status IN ('succeeded', 'released', 'completed')
  AND builder_job_id = ANY(:jobIds::text[])
