WITH input AS (
  SELECT :platform::nullable(text) AS target_platform
)
SELECT c.id, c.platform, c.ciphertext, c.key_version, c.summary, c.created_at, c.updated_at, c.created_by
FROM public.app_build_credentials AS c, input
WHERE c.app_id = :appId
  AND (input.target_platform IS NULL OR c.platform = input.target_platform)
