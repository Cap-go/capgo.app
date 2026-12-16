UPDATE public.channels
SET review_hold_versions = pg_catalog.array_append(review_hold_versions, :nativeVersion::text)
WHERE app_id = :appId
  AND ios = true
  AND allow_prod = true
  AND NOT (:nativeVersion::text = ANY(review_hold_versions))
  AND pg_catalog.cardinality(review_hold_versions) < 50
RETURNING id, name
