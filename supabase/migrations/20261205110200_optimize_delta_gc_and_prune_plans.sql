-- Optimize hot delta GC / pruning query plans and drop unused daily_version index:
--
-- 1. delta_prune_expired_versions(): PostgreSQL underestimated unnest(vf.file_ids)
--    cardinality in stage 1 (~7k estimated vs ~1M actual for busy apps), choosing
--    a Merge Join that externally sorted ~1M rows to temp disk (~16-34 MB/tick;
--    >100 GB cumulative temp I/O). Scoping enable_mergejoin = off to this function
--    forces a Hash Join on the <=2,500-row candidates CTE (~60 KB in memory) with
--    zero temp spill (measured 1,175 ms -> 429 ms on the largest production app).
--
-- 2. delta_gc_unreferenced_paths(p_paths text[]): replace per-path correlated
--    `vf.file_ids @> ARRAY[df.id]` GIN probes with a single InitPlan
--    `vf.file_ids && (SELECT array_agg(DISTINCT id) FROM matched_df)` lookup
--    (measured 668 ms -> 43 ms on a 1,000-path mixed batch; eliminates ~34 GB
--    of GIN buffer reads).
--
-- 3. Drop unused index `public.idx_daily_version_version_name` (19 MB, 0 scans;
--    queries filter by app_id via daily_version_app_date_version_name_key).

SET lock_timeout = '5s';

ALTER FUNCTION public.delta_prune_expired_versions(integer, integer)
  SET enable_mergejoin = off;

CREATE OR REPLACE FUNCTION public.delta_gc_unreferenced_paths(p_paths text[])
RETURNS text[]
LANGUAGE sql
STABLE
SET search_path = ''
SET enable_mergejoin = off
AS $$
  WITH input_paths (path, path_key) AS MATERIALIZED (
    SELECT DISTINCT p.path, public.delta_path_key(p.path)
    FROM pg_catalog.unnest(p_paths) AS p (path)
  ),
  matched_df (id, path_key) AS MATERIALIZED (
    SELECT df.id, df.path_key
    FROM input_paths AS ip
    INNER JOIN public.delta_files AS df ON df.path_key = ip.path_key
  ),
  referenced_keys (path_key) AS MATERIALIZED (
    SELECT DISTINCT md.path_key
    FROM public.version_files AS vf
    INNER JOIN public.app_versions AS av ON av.id = vf.app_version_id
    CROSS JOIN LATERAL pg_catalog.unnest(vf.file_ids) AS u (id)
    INNER JOIN matched_df AS md ON md.id = u.id
    WHERE vf.file_ids && (SELECT pg_catalog.array_agg(DISTINCT id) FROM matched_df)
      AND public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
  )
  SELECT COALESCE(pg_catalog.array_agg(ip.path), '{}'::text[])
  FROM input_paths AS ip
  WHERE NOT EXISTS (
    SELECT 1
    FROM referenced_keys AS rk
    WHERE rk.path_key = ip.path_key
  )
$$;

ALTER FUNCTION public.delta_gc_unreferenced_paths(text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delta_gc_unreferenced_paths(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delta_gc_unreferenced_paths(text[]) TO service_role;

DROP INDEX IF EXISTS public.idx_daily_version_version_name;
