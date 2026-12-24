WITH input AS (
  SELECT :removedAt::nullable(timestamptz) AS removed_at
)
INSERT INTO public.version_meta (timestamp, app_id, version_id, size, lifetime)
SELECT
  GREATEST(added.timestamp, pg_catalog.timezone('UTC', LEAST(COALESCE(input.removed_at, pg_catalog.now()), pg_catalog.now()))),
  added.app_id, added.version_id, -added.size, added.lifetime
FROM public.version_meta added
CROSS JOIN input
WHERE added.app_id = :appId
  AND added.version_id = :versionId
  AND added.size > 0
  AND NOT EXISTS (
    SELECT 1 FROM public.version_meta removed
    WHERE removed.app_id = added.app_id
      AND removed.version_id = added.version_id
      AND removed.lifetime = added.lifetime
      AND removed.size < 0
  )
  AND (added.lifetime = 0 OR input.removed_at IS NULL OR added.timestamp <= pg_catalog.timezone('UTC', input.removed_at))
  AND NOT EXISTS (
    SELECT 1 FROM public.app_versions live
    WHERE live.id = added.version_id
      AND NOT live.deleted
  )
ON CONFLICT DO NOTHING
