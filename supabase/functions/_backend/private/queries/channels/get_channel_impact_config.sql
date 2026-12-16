SELECT
  ch.id,
  ch.name,
  ch.public,
  ch.allow_device_self_set,
  ch.paused_at,
  ch.review_hold_versions,
  ch.disable_auto_update,
  ch.disable_auto_update_under_native,
  ch.ios,
  ch.android,
  ch.electron,
  ch.allow_prod,
  ch.allow_dev,
  ch.allow_device,
  ch.allow_emulator,
  ch.update_package,
  ch.rollout_enabled,
  ch.rollout_percentage_bps,
  ch.rollout_paused_at,
  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.version) AS current_bundle,
  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name) FROM public.app_versions av WHERE av.id = ch.rollout_version) AS rollout_bundle,
  (SELECT pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL)
    FROM public.deploy_history dh
    JOIN public.app_versions av ON av.id = dh.version_id
    WHERE dh.channel_id = ch.id
      AND dh.app_id = ch.app_id
      AND dh.version_id IS DISTINCT FROM ch.version
      AND av.deleted = false
      AND av.name NOT IN ('builtin', 'unknown')
    ORDER BY dh.deployed_at DESC NULLS LAST, dh.id DESC
    LIMIT 1) AS previous_bundle,
  (SELECT pg_catalog.json_agg(pg_catalog.json_build_object('id', av.id, 'name', av.name, 'min_update_version', av.min_update_version, 'key_id', av.key_id, 'has_zip', av.r2_path IS NOT NULL OR av.external_url IS NOT NULL, 'deleted', av.deleted))
    FROM public.app_versions av
    WHERE av.app_id = ch.app_id AND av.id = ANY(:bundleIds::bigint[])) AS bundles,
  EXISTS (SELECT 1 FROM public.channels sc WHERE sc.app_id = ch.app_id AND sc.allow_device_self_set) AS app_allows_self_assignment
FROM public.channels ch
WHERE ch.id = :channelId::int8 AND ch.app_id = :appId
