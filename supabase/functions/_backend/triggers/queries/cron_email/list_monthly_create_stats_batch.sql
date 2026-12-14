WITH input AS (
  SELECT :startIso::timestamptz AS start_iso, :endExclusiveIso::timestamptz AS end_exclusive_iso
)
SELECT
  a.app_id,
  a.owner_org,
  (SELECT count(*)::int FROM public.app_versions av
    WHERE av.app_id = a.app_id AND av.created_at >= input.start_iso AND av.created_at < input.end_exclusive_iso) AS bundle_count,
  (SELECT count(*)::int FROM public.deploy_history dh
    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_iso AND dh.deployed_at < input.end_exclusive_iso) AS publish_count
FROM input
CROSS JOIN public.apps a
WHERE a.app_id = ANY(:appIds::text[]) AND a.owner_org IS NOT NULL
