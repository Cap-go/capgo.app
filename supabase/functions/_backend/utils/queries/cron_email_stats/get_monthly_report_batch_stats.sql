WITH input AS (
  SELECT :appIds::text[] AS app_ids, :startAt::timestamptz AS start_at, :endAt::timestamptz AS end_at
)
SELECT
  a.app_id,
  a.owner_org,
  (SELECT count(*)::int FROM public.app_versions av
    WHERE av.app_id = a.app_id AND av.created_at >= input.start_at AND av.created_at < input.end_at) AS bundle_count,
  (SELECT count(*)::int FROM public.deploy_history dh
    WHERE dh.app_id = a.app_id AND dh.deployed_at >= input.start_at AND dh.deployed_at < input.end_at) AS publish_count
FROM input
JOIN public.apps a ON a.app_id = ANY(input.app_ids) AND a.owner_org IS NOT NULL
