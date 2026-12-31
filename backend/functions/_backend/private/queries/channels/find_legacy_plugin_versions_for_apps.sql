WITH ranges AS MATERIALIZED (
  SELECT major, minor,
    major::text || '.' || minor::text AS lo,
    major::text || '.' || minor::text || '/' AS hi
  FROM unnest(ARRAY[5, 6, 7]::int[]) AS majors(major)
  CROSS JOIN generate_series(0, 33) AS minors(minor)
),
-- Use the same collation as the exact seeks. The largest upper bound
-- need not come from minor 33 (for example, '7.9/' sorts later under C).
candidates AS MATERIALIZED (
  SELECT target.app_id, first_hit.plugin_version
  FROM unnest(:appIds::varchar[]) AS target(app_id)
  CROSS JOIN LATERAL (
    SELECT d.plugin_version
    FROM public.devices d
    WHERE d.app_id = target.app_id
      AND d.is_prod IS TRUE
      AND d.is_emulator IS NOT TRUE
      AND d.plugin_version >= (SELECT min(lo) FROM ranges)
      AND d.plugin_version < (SELECT max(hi) FROM ranges)
    ORDER BY d.plugin_version
    LIMIT 1
  ) first_hit
)
SELECT c.app_id, hit.plugin_version
FROM candidates c
-- No range ending at or before the first eligible version can match.
JOIN ranges r ON r.hi > c.plugin_version
CROSS JOIN LATERAL (
  SELECT d.plugin_version
  FROM public.devices d
  WHERE d.app_id = c.app_id
    AND d.is_prod IS TRUE
    AND d.is_emulator IS NOT TRUE
    AND d.plugin_version >= r.lo
    AND d.plugin_version < r.hi
  ORDER BY d.plugin_version
  LIMIT 1
) hit
ORDER BY r.major, r.minor
