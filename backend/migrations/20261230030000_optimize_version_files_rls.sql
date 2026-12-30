-- Optimize public.version_files SELECT RLS from O(N_versions) array materialization
-- to an O(1) primary-key probe on public.app_versions while keeping all
-- version_files queries strictly STABLE (preserving Reylo readOnly: true / replica
-- routing).
--
-- Previously, "Allow select for auth, api keys (read+)" evaluated:
--   app_version_id = ANY (COALESCE((SELECT public.readable_app_version_ids()), '{}'::bigint[]))
-- which scanned every historical app_versions row across all readable apps and
-- built a deduplicated bigint[] on every manifest page load.
--
-- Replacing it with a STABLE SECURITY DEFINER 1-arg predicate
-- public.is_readable_app_version_id(bigint):
--   1. Plans a single PK lookup on app_versions_pkey (id = p_app_version_id)
--      against the caller's own app_versions_readable_app_ids() (O(1) time and
--      buffers regardless of org version count).
--   2. Exposes zero oracle surface: callers cannot supply app_ids, and the
--      predicate reveals no more than readable_app_version_ids().
--   3. Stays strictly STABLE (unlike querying public.app_versions under its
--      VOLATILE PATCH/PUT/DELETE RLS branch), keeping Reylo readOnly: true
--      intact on all version_files/version_manifest queries.
--   4. Adds a RESTRICTIVE STABLE "Prevent non 2FA access" policy on
--      public.version_files (mirroring public.app_versions) so MFA-enrolled
--      sessions at aal1 cannot read version_files.
--
-- public.readable_app_version_ids() is intentionally retained untouched for
-- backward compatibility with published CLIs and existing SQL contracts.

CREATE OR REPLACE FUNCTION public.is_readable_app_version_id(p_app_version_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.app_versions AS av
    WHERE av.id = p_app_version_id
      AND av.app_id = ANY (
        COALESCE((SELECT public.app_versions_readable_app_ids()), '{}'::character varying[])
      )
  )
$$;

ALTER FUNCTION public.is_readable_app_version_id(bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_readable_app_version_id(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_readable_app_version_id(bigint) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.is_readable_app_version_id(bigint) IS 'Returns whether a single app_version_id belongs to the caller''s RBAC bundle-read app set via an O(1) primary-key lookup.';

DROP POLICY IF EXISTS "Allow select for auth, api keys (read+)" ON public.version_files;

CREATE POLICY "Allow select for auth, api keys (read+)"
  ON public.version_files
  FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT pg_catalog.cardinality(COALESCE(public.app_versions_readable_app_ids(), '{}'::character varying[])) > 0)
    AND public.is_readable_app_version_id(app_version_id)
  );

DROP POLICY IF EXISTS "Prevent non 2FA access" ON public.version_files;

CREATE POLICY "Prevent non 2FA access"
  ON public.version_files
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING ((SELECT public.verify_mfa() AS verify_mfa));
