-- The cleanup jobs rely on exactly the rows exposed by public.manifest.
-- delta_file_s3_path returns the stored path when path_sha is null. Otherwise
-- it returns an orgs/ path or NULL, neither of which can match demo/.
-- Keep the version as the authority even for deleted versions and references
-- to another app's file. CREATE OR REPLACE preserves the owner and grants.
CREATE OR REPLACE FUNCTION public.has_seeded_demo_data(p_app_id text)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.app_versions AS av
    INNER JOIN public.version_files AS vf ON vf.app_version_id = av.id
    -- ANY batches primary-key lookups in index order. A small initial batch
    -- lets early demo hits short-circuit before sorting a large mixed manifest.
    -- The complete array also handles unusual lower bounds and null entries.
    CROSS JOIN LATERAL (VALUES (vf.file_ids[1:32]), (vf.file_ids)) AS probe(ids)
    INNER JOIN public.delta_files AS df ON df.id = ANY(probe.ids)
    WHERE av.app_id = p_app_id
      AND df.path_sha IS NULL
      AND df.s3_path LIKE ('demo/' || p_app_id || '/%')
  );
$$;
