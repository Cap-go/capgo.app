WITH prev AS (
  SELECT av.id, av.app_id, av.manifest_count,
    (av.manifest IS NOT NULL AND EXISTS (SELECT 1 FROM public.version_files AS vf WHERE vf.app_version_id = av.id)) AS clear_json
  FROM public.app_versions AS av WHERE av.id = :versionId
), upd AS (
  UPDATE public.app_versions AS av
  SET manifest_count = 0, manifest = CASE WHEN prev.clear_json THEN NULL ELSE av.manifest END
  FROM prev WHERE av.id = prev.id AND (prev.manifest_count > 0 OR prev.clear_json)
  RETURNING prev.app_id, prev.manifest_count AS prev_count
)
UPDATE public.apps AS a
SET manifest_bundle_count = GREATEST(a.manifest_bundle_count - 1, 0), updated_at = now()
FROM upd WHERE a.app_id = upd.app_id AND upd.prev_count > 0
