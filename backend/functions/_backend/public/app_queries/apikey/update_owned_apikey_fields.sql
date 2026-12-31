UPDATE public.apikeys
SET name = COALESCE(:name::nullable(text), name),
    expires_at = CASE WHEN :updateExpiresAt::boolean THEN :expiresAt::nullable(timestamptz) ELSE expires_at END
WHERE apikeys.id = :apikeyId::bigint AND apikeys.user_id = :userId::uuid
RETURNING created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id
