UPDATE auth_cf.identities
SET user_id = :originalUserId,
    updated_at = now()
WHERE user_id = :duplicateUserId
  AND provider = ANY(:trustedProviders::text[])
RETURNING id
