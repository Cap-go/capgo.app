SELECT public.lock_rbac_apikey_principals(ARRAY(
  SELECT a.rbac_id
  FROM public.apikeys a
  WHERE a.user_id = :userId::uuid
))
