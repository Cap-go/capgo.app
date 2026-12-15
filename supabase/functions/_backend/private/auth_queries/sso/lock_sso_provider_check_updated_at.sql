SELECT updated_at = :expectedUpdatedAt::timestamptz AS unchanged,
       updated_at::text AS updated_at
FROM public.sso_providers
WHERE id = :id
FOR UPDATE
