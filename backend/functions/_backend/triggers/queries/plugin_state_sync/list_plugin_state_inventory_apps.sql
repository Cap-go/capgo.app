SELECT inventory.app_id FROM (
  (SELECT app_id FROM public.apps WHERE app_id > :after ORDER BY app_id LIMIT :innerLimit)
  UNION SELECT known.app_id FROM pg_catalog.unnest(:knownIds::text[]) AS known(app_id)
) inventory ORDER BY inventory.app_id LIMIT :outerLimit
