-- Optimize public.version_files SELECT RLS from O(N_versions) array materialization
-- to an O(1) primary-key probe on public.app_versions while evaluating
-- public.app_versions_readable_app_ids() at statement level (via scalar
-- InitPlans rather than per scanned row) and keeping all version_files queries
-- strictly STABLE (preserving Reylo readOnly: true / replica routing).
--
-- Previously, "Allow select for auth, api keys (read+)" evaluated:
--   app_version_id = ANY (COALESCE((SELECT public.readable_app_version_ids()), '{}'::bigint[]))
-- which scanned every historical app_versions row across all readable apps and
-- built a deduplicated bigint[] on every manifest page load.
--
-- Replacing it with a STABLE SECURITY DEFINER helper in the non-PostgREST
-- rbac_internal schema:
--   rbac_internal.is_app_version_in_readable_apps(
--     app_version_id,
--     (SELECT public.app_versions_readable_app_ids())
--   )
--   1. Evaluates public.app_versions_readable_app_ids() at statement level via
--      scalar InitPlans (leading cardinality guard + helper argument), never
--      per scanned row.
--   2. Plans an O(1) PK lookup on app_versions_pkey (id = p_app_version_id)
--      against that precomputed app_id array regardless of org version count.
--   3. Lives in rbac_internal (not exposed by PostgREST) so it cannot be called
--      as an HTTP RPC oracle.
--   4. Stays strictly STABLE (unlike querying public.app_versions under its
--      VOLATILE PATCH/PUT/DELETE RLS branch), keeping Reylo readOnly: true
--      intact on all version_files, version_manifest, and manifest queries.
--   5. Adds a RESTRICTIVE STABLE "Prevent non 2FA access" policy on
--      public.version_files (mirroring public.app_versions) so MFA-enrolled
--      sessions at aal1 cannot read version_files.
--
-- public.readable_app_version_ids() is intentionally retained untouched for
-- backward compatibility with published CLIs and existing SQL contracts.

CREATE OR REPLACE FUNCTION rbac_internal.is_app_version_in_readable_apps(
  p_app_version_id bigint,
  p_readable_app_ids character varying[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN p_readable_app_ids IS NULL OR pg_catalog.cardinality(p_readable_app_ids) = 0 THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.app_versions AS av
      WHERE av.id = p_app_version_id
        AND av.app_id = ANY (p_readable_app_ids)
    )
  END
$$;

ALTER FUNCTION rbac_internal.is_app_version_in_readable_apps(bigint, character varying[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION rbac_internal.is_app_version_in_readable_apps(bigint, character varying[]) FROM PUBLIC;
GRANT USAGE ON SCHEMA rbac_internal TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION rbac_internal.is_app_version_in_readable_apps(bigint, character varying[]) TO anon, authenticated, service_role;

COMMENT ON FUNCTION rbac_internal.is_app_version_in_readable_apps(bigint, character varying[]) IS 'RLS helper: checks whether a single app_version_id belongs to a precomputed statement-level readable app_id array via an O(1) primary-key lookup. Lives in rbac_internal (not PostgREST-exposed).';

DROP POLICY IF EXISTS "Allow select for auth, api keys (read+)" ON public.version_files;

CREATE POLICY "Allow select for auth, api keys (read+)"
  ON public.version_files
  FOR SELECT
  TO anon, authenticated
  USING (
    (SELECT pg_catalog.cardinality(COALESCE(public.app_versions_readable_app_ids(), '{}'::character varying[])) > 0)
    AND rbac_internal.is_app_version_in_readable_apps(
      app_version_id,
      COALESCE((SELECT public.app_versions_readable_app_ids()), '{}'::character varying[])
    )
  );

DROP POLICY IF EXISTS "Prevent non 2FA access" ON public.version_files;

CREATE POLICY "Prevent non 2FA access"
  ON public.version_files
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING ((SELECT public.verify_mfa() AS verify_mfa));
