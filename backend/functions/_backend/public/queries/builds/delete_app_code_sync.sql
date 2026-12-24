DELETE FROM public.app_code_sync AS cs
WHERE cs.app_id = :appId
RETURNING cs.owner_org AS row_owner_org,
  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cs.app_id), cs.owner_org) AS current_owner_org,
  cs.repository,
  cs.branch
