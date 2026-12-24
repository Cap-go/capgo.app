WITH signals AS (
  SELECT * FROM pg_catalog.jsonb_to_recordset(:signals::jsonb) AS s(
    app_id varchar, last_device_at timestamptz,
    has_app_store boolean, has_testflight boolean, has_play_unknown boolean,
    has_native boolean, has_install_source boolean,
    first_bundle_at timestamptz, last_bundle_at timestamptz,
    first_install_at timestamptz, last_install_at timestamptz,
    first_build_at timestamptz, first_success_at timestamptz, last_build_at timestamptz
  )
), computed AS MATERIALIZED (
  SELECT a.app_id, pg_catalog.jsonb_set(
    a.onboarding, '{features}',
    COALESCE(a.onboarding->'features', '{}'::jsonb) || pg_catalog.jsonb_build_object(
      'cli_install', public.merge_app_onboarding_feature(
        a.onboarding->'features'->'cli_install', s.last_device_at,
        s.last_device_at, s.last_device_at, NULL),
      'ota', public.merge_app_onboarding_feature(
        a.onboarding->'features'->'ota', s.first_bundle_at, s.first_install_at,
        GREATEST(s.last_install_at, s.last_bundle_at),
        CASE
          WHEN s.has_app_store THEN 'store_live'
          WHEN s.has_testflight THEN 'testflight'
          WHEN s.has_play_unknown THEN 'play_unknown'
          WHEN s.has_native THEN 'native_unknown'
          WHEN s.has_install_source THEN 'local_only'
          ELSE 'no_device'
        END),
      'builder', public.merge_app_onboarding_feature(
        a.onboarding->'features'->'builder', s.first_build_at,
        s.first_success_at, s.last_build_at, NULL)
    ), true
  ) AS new_onboarding
  FROM public.apps a
  JOIN signals s ON s.app_id = a.app_id
  JOIN public.app_onboarding state ON state.app_id = s.app_id
  WHERE state.refreshed_at IS NULL OR state.refreshed_at < :queuedAt::timestamptz
), updated AS (
  UPDATE public.apps a SET onboarding = computed.new_onboarding
  FROM computed
  WHERE a.app_id = computed.app_id
    AND a.onboarding IS DISTINCT FROM computed.new_onboarding
  RETURNING a.app_id
)
INSERT INTO public.app_onboarding (app_id, refreshed_at)
SELECT app_id, pg_catalog.now() FROM computed
ON CONFLICT (app_id) DO UPDATE
SET refreshed_at = EXCLUDED.refreshed_at
RETURNING app_id
