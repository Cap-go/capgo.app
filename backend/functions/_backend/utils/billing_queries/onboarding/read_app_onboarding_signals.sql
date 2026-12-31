SELECT batch.app_id,
  d.last_device_at, d.has_app_store, d.has_testflight,
  d.has_play_unknown, d.has_native, d.has_install_source,
  v.first_bundle_at, v.last_bundle_at,
  dv.first_install_at, dv.last_install_at,
  br.first_build_at, br.first_success_at, br.last_build_at
FROM pg_catalog.unnest(:dueIds::varchar[]) AS batch(app_id)
LEFT JOIN LATERAL (
  SELECT
    EXISTS (
      SELECT 1 FROM public.devices
      WHERE app_id = batch.app_id AND install_source = 'app_store'
    ) AS has_app_store,
    EXISTS (
      SELECT 1 FROM public.devices
      WHERE app_id = batch.app_id AND install_source = 'testflight'
    ) AS has_testflight,
    EXISTS (
      SELECT 1 FROM public.devices
      WHERE app_id = batch.app_id
        AND install_source IN ('google_play', 'amazon_appstore', 'samsung_galaxy_store', 'huawei_appgallery')
    ) AS has_play_unknown,
    EXISTS (
      SELECT 1 FROM public.devices
      WHERE app_id = batch.app_id AND is_prod IS TRUE AND is_emulator IS NOT TRUE
    ) AS has_native,
    EXISTS (
      SELECT 1 FROM public.devices
      WHERE app_id = batch.app_id AND install_source IS NOT NULL
    ) AS has_install_source,
    (
      SELECT updated_at FROM public.devices
      WHERE app_id = batch.app_id
        AND (install_source IS NOT NULL OR (is_prod IS TRUE AND is_emulator IS NOT TRUE))
      ORDER BY updated_at DESC
      LIMIT 1
    ) AS last_device_at
) d ON true
LEFT JOIN LATERAL (
  SELECT
    LEAST(
      (
        SELECT created_at FROM public.app_versions
        WHERE app_id = batch.app_id AND deleted = false
          AND created_at IS NOT NULL
          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'
        ORDER BY created_at ASC
        LIMIT 1
      ),
      (
        SELECT created_at FROM public.app_versions
        WHERE app_id = batch.app_id AND deleted IS NULL
          AND created_at IS NOT NULL
          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'
        ORDER BY created_at ASC
        LIMIT 1
      )
    ) AS first_bundle_at,
    GREATEST(
      (
        SELECT created_at FROM public.app_versions
        WHERE app_id = batch.app_id AND deleted = false
          AND created_at IS NOT NULL
          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'
        ORDER BY created_at DESC
        LIMIT 1
      ),
      (
        SELECT created_at FROM public.app_versions
        WHERE app_id = batch.app_id AND deleted IS NULL
          AND created_at IS NOT NULL
          AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'
        ORDER BY created_at DESC
        LIMIT 1
      )
    ) AS last_bundle_at
) v ON true
LEFT JOIN LATERAL (
  SELECT
    (
      SELECT date::timestamptz FROM public.daily_version
      WHERE app_id = batch.app_id AND install > 0
      ORDER BY daily_version.date ASC
      LIMIT 1
    ) AS first_install_at,
    (
      SELECT date::timestamptz FROM public.daily_version
      WHERE app_id = batch.app_id AND install > 0
      ORDER BY daily_version.date DESC
      LIMIT 1
    ) AS last_install_at
) dv ON true
LEFT JOIN LATERAL (
  SELECT min(created_at) AS first_build_at,
    min(completed_at) FILTER (WHERE status IN ('succeeded', 'released')) AS first_success_at,
    max(COALESCE(completed_at, created_at)) AS last_build_at
  FROM public.build_requests WHERE app_id = batch.app_id
) br ON true
ORDER BY batch.app_id
