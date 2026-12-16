UPDATE public.channels
SET review_hold_versions = ARRAY(
  SELECT v
  FROM pg_catalog.unnest(review_hold_versions) WITH ORDINALITY AS t(v, ord)
  WHERE NOT (v = ANY(:releasedVersions::text[]))
  ORDER BY ord
)
WHERE id = :channelId::bigint
  AND app_id = :appId
  AND review_hold_versions && :releasedVersions::text[]
RETURNING id, name, review_hold_versions
