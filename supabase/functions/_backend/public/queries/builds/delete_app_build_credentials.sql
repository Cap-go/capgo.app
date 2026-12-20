DELETE FROM public.app_build_credentials AS cred
WHERE cred.app_id = :appId AND cred.platform = :platform
RETURNING cred.id,
  COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cred.app_id), cred.owner_org) AS owner_org,
  cred.summary,
  cred.updated_at
