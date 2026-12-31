-- The version lookup already requires av.app_id = a.app_id. Check bundle
-- access on that outer ID so the index scan need not process the entire
-- readable array for every app. CREATE OR REPLACE preserves the grants.

CREATE OR REPLACE FUNCTION public.get_org_apps_with_last_upload(p_org_id uuid, p_search text DEFAULT NULL::text, p_sort_by text DEFAULT 'last_upload_at'::text, p_sort_desc boolean DEFAULT true, p_limit integer DEFAULT 10, p_offset integer DEFAULT 0) RETURNS TABLE(created_at timestamp with time zone, app_id character varying, icon_url character varying, user_id uuid, name character varying, last_version character varying, updated_at timestamp with time zone, id uuid, retention bigint, owner_org uuid, default_upload_channel character varying, transfer_history jsonb[], channel_device_count bigint, manifest_bundle_count bigint, expose_metadata boolean, allow_preview boolean, allow_device_custom_id boolean, need_onboarding boolean, existing_app boolean, ios_store_url text, android_store_url text, stats_updated_at timestamp without time zone, stats_refresh_requested_at timestamp without time zone, build_timeout_seconds bigint, build_timeout_updated_at timestamp with time zone, block_provider_infra_requests boolean, last_upload_at timestamp with time zone, total_count bigint)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_search text := NULLIF(pg_catalog.btrim(COALESCE(p_search, '')), '');
  v_sort text := CASE WHEN p_sort_by IN ('name', 'last_version', 'updated_at', 'created_at', 'last_upload_at') THEN p_sort_by ELSE 'last_upload_at' END;
  v_desc boolean := COALESCE(p_sort_desc, true);
BEGIN
  RETURN QUERY
  WITH scoped AS (
    SELECT
      a.created_at, a.app_id, a.icon_url, a.user_id, a.name, a.last_version, a.updated_at, a.id,
      a.retention, a.owner_org, a.default_upload_channel, a.transfer_history, a.channel_device_count,
      a.manifest_bundle_count, a.expose_metadata, a.allow_preview, a.allow_device_custom_id,
      a.need_onboarding, a.existing_app, a.ios_store_url, a.android_store_url, s.stats_updated_at,
      s.stats_refresh_requested_at, a.build_timeout_seconds, a.build_timeout_updated_at,
      a.block_provider_infra_requests, lv.created_at AS last_upload_at
    FROM public.apps a
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
    LEFT JOIN LATERAL (
      SELECT av.created_at
      FROM public.app_versions av
      WHERE av.app_id = a.app_id AND av.name = a.last_version AND av.deleted = false
        -- Hash bundle access once, outside the per-app version index scan.
        -- The scalar SELECT keeps the helper in an InitPlan even with a custom plan.
        AND a.app_id IN (SELECT pg_catalog.unnest((SELECT public.app_versions_readable_app_ids())))
      ORDER BY av.created_at DESC
      LIMIT 1
    ) lv ON a.last_version IS NOT NULL
    WHERE a.owner_org = p_org_id
      AND a.app_id = ANY (COALESCE((SELECT public.apps_readable_app_ids()), ARRAY[]::character varying[]))
      AND (v_search IS NULL OR a.name ILIKE '%' || v_search || '%' OR a.app_id ILIKE '%' || v_search || '%')
  )
  SELECT s.*, COUNT(*) OVER () AS total_count
  FROM scoped s
  ORDER BY
    CASE WHEN v_sort = 'last_upload_at' AND v_desc THEN s.last_upload_at END DESC NULLS LAST,
    CASE WHEN v_sort = 'last_upload_at' AND NOT v_desc THEN s.last_upload_at END ASC NULLS LAST,
    CASE WHEN v_sort = 'updated_at' AND v_desc THEN s.updated_at END DESC NULLS LAST,
    CASE WHEN v_sort = 'updated_at' AND NOT v_desc THEN s.updated_at END ASC NULLS LAST,
    CASE WHEN v_sort = 'created_at' AND v_desc THEN s.created_at END DESC NULLS LAST,
    CASE WHEN v_sort = 'created_at' AND NOT v_desc THEN s.created_at END ASC NULLS LAST,
    CASE WHEN v_sort = 'name' AND v_desc THEN s.name END DESC NULLS LAST,
    CASE WHEN v_sort = 'name' AND NOT v_desc THEN s.name END ASC NULLS LAST,
    CASE WHEN v_sort = 'last_version' AND v_desc THEN s.last_version END DESC NULLS LAST,
    CASE WHEN v_sort = 'last_version' AND NOT v_desc THEN s.last_version END ASC NULLS LAST,
    s.app_id ASC
  LIMIT v_limit OFFSET v_offset;
END;
$$;
