WITH production AS (
  SELECT DISTINCT ON (ch.app_id)
    ch.app_id,
    av.native_packages AS production_native_packages,
    av.cli_version AS production_cli_version
  FROM public.channels ch
  INNER JOIN public.app_versions av ON av.id = ch.version
  WHERE ch.name = 'production'
    AND ch.version IS NOT NULL
    AND COALESCE(av.deleted, false) = false
  ORDER BY ch.app_id, ch.id
),
latest AS (
  SELECT DISTINCT ON (av.app_id)
    av.app_id,
    av.native_packages AS latest_native_packages,
    av.cli_version AS latest_cli_version
  FROM public.app_versions av
  WHERE COALESCE(av.deleted, false) = false
  ORDER BY av.app_id, av.id DESC
)
SELECT
  a.app_id,
  (p.app_id IS NOT NULL) AS has_production_channel,
  p.production_native_packages,
  p.production_cli_version,
  (l.app_id IS NOT NULL) AS has_latest_upload,
  l.latest_native_packages,
  l.latest_cli_version
FROM public.apps a
LEFT JOIN production p ON p.app_id = a.app_id
LEFT JOIN latest l ON l.app_id = a.app_id
