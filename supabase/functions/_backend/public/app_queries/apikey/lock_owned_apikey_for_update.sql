SELECT expires_at
FROM public.apikeys
WHERE apikeys.id = :apikeyId::bigint AND apikeys.user_id = :userId::uuid
FOR UPDATE