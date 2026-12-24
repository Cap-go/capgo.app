SELECT pending.app_id
FROM pg_catalog.unnest(:appIds::varchar[]) AS pending(app_id)
WHERE EXISTS (
  SELECT 1 FROM public.app_versions v
  WHERE v.app_id = pending.app_id
    AND v.deleted IS FALSE
    AND v.name NOT IN ('builtin', 'unknown')
    AND v.storage_provider <> 'revert_to_builtin'
    AND (
      v.manifest_count > 0 OR COALESCE(v.external_url, '') <> '' OR EXISTS (
        SELECT 1 FROM public.app_versions_meta vm WHERE vm.id = v.id AND vm.size > 0
      )
    )
)
