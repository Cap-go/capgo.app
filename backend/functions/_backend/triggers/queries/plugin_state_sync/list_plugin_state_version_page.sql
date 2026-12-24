WITH input AS (
  SELECT :after::nullable(text) AS after_cursor
)
SELECT av.id, av.owner_org, av.name, av.deleted
FROM input
CROSS JOIN public.app_versions av
WHERE av.app_id = :appId AND (input.after_cursor IS NULL OR av.name > input.after_cursor)
ORDER BY av.name
LIMIT :limit
