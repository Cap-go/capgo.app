SELECT EXISTS (
  SELECT 1 FROM public.apikeys WHERE user_id = :userId::uuid
) AS has_keys
