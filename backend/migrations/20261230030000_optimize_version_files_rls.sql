-- Optimize public.version_files SELECT RLS from O(N_versions) array materialization
-- to an O(1) primary-key probe on public.app_versions.
--
-- Previously, "Allow select for auth, api keys (read+)" evaluated:
--   app_version_id = ANY (COALESCE((SELECT public.readable_app_version_ids()), '{}'::bigint[]))
-- which scanned every historical app_versions row across all readable apps and
-- built a deduplicated bigint[] on every manifest page load.
--
-- Replacing it with an EXISTS probe against public.app_versions:
--   1. Plans a single PK lookup on app_versions_pkey (id = version_files.app_version_id)
--      for filtered manifest/version_files queries (O(1) time and buffers regardless
--      of org version count).
--   2. Introduces zero new SECURITY DEFINER functions (zero client-callable oracle
--      surface) and delegates directly to public.app_versions RLS (preserving
--      deleted-version visibility, API-key scoping, and Prevent non 2FA access).
--   3. Short-circuits via a statement-level InitPlan cardinality guard when the
--      caller has no readable apps (e.g. anonymous requests without a valid capgkey),
--      avoiding scanning app_versions on unfiltered probes.
--
-- public.readable_app_version_ids() is intentionally retained untouched for
-- backward compatibility with published CLIs and existing SQL contracts.

DROP POLICY IF EXISTS "Allow select for auth, api keys (read+)" ON public.version_files;

CREATE POLICY "Allow select for auth, api keys (read+)"
  ON public.version_files
  FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT pg_catalog.cardinality(COALESCE(public.app_versions_readable_app_ids(), '{}'::character varying[])) > 0)
    AND EXISTS (
      SELECT 1
      FROM public.app_versions AS av
      WHERE av.id = version_files.app_version_id
    )
  );
