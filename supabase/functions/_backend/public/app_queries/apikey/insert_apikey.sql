WITH input AS (
  SELECT
    :userId::uuid AS user_id,
    :isHashed::boolean AS is_hashed,
    :plainKey::text AS plain_key,
    :name::text AS name,
    :expiresAt::nullable(timestamptz) AS expires_at
)
INSERT INTO public.apikeys (
  user_id,
  key,
  key_hash,
  name,
  expires_at
)
SELECT
  input.user_id,
  CASE WHEN input.is_hashed THEN NULL ELSE input.plain_key END,
  CASE WHEN input.is_hashed THEN encode(extensions.digest(input.plain_key, 'sha256'), 'hex') ELSE NULL END,
  input.name,
  input.expires_at
FROM input
RETURNING *
