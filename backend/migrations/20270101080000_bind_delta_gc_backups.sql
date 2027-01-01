-- NULL identifies pre-upgrade trash keys. No rewrite or backfill.
ALTER TABLE public.delta_gc_unsettled_deletes ADD COLUMN backup_id uuid;

-- The argument is the result of the existing lease function. Bind only the
-- authorized subset, in the same statement. A mismatch rolls back the lease.
CREATE FUNCTION private.delta_gc_bind_backup(p_paths text[], p_backup_id uuid)
RETURNS text[] LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  bound integer;
BEGIN
  IF p_backup_id IS NULL THEN
    RAISE EXCEPTION 'Missing delta GC backup id';
  END IF;
  IF pg_catalog.cardinality(p_paths) > 0 THEN
    UPDATE public.delta_gc_unsettled_deletes
    SET backup_id = p_backup_id
    WHERE path = ANY(p_paths) AND backup_id IS NULL;
    GET DIAGNOSTICS bound = ROW_COUNT;
    IF bound <> pg_catalog.cardinality(p_paths) THEN
      RAISE EXCEPTION 'Incomplete delta GC backup binding';
    END IF;
  END IF;
  RETURN p_paths;
END;
$$;

-- Keep the batched reference check. Older workers must never claim a row
-- whose backup they cannot locate, even during rollback.
CREATE OR REPLACE FUNCTION private.delta_gc_claim_unsettled(
  p_limit integer, p_include_versioned boolean
) RETURNS TABLE(path text, referenced boolean, backup_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT u.path
    FROM public.delta_gc_unsettled_deletes AS u
    WHERE (p_include_versioned OR u.backup_id IS NULL)
      AND u.recorded_at < now() - CASE u.checks
      WHEN 0 THEN interval '1 minute'
      WHEN 1 THEN interval '1 hour'
      ELSE interval '1 day'
    END
    ORDER BY u.recorded_at
    LIMIT GREATEST(COALESCE(p_limit, 20), 1)
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS MATERIALIZED (
    -- Re-checked by a later run if this one does not settle it.
    UPDATE public.delta_gc_unsettled_deletes AS u
    SET recorded_at = now()
    FROM due
    WHERE u.path = due.path
    RETURNING u.path, u.app_id, u.backup_id
  ),
  unreferenced AS MATERIALIZED (
    SELECT public.delta_gc_unreferenced_paths(
      ARRAY(SELECT c.path FROM claimed AS c)
    ) AS paths
  )
  -- An in-progress upload may already have skipped re-sending the object
  -- while its version_files row does not exist yet: treat it as referenced.
  -- A kept version's bundle zip at that key counts too.
  SELECT
    claimed.path,
    public.delta_app_has_upload_in_progress(claimed.app_id)
    OR NOT (claimed.path = ANY (unreferenced.paths))
    OR EXISTS (
      SELECT 1 FROM public.app_versions AS av
      WHERE av.app_id = claimed.app_id
        AND av.r2_path = claimed.path
        AND public.delta_version_keeps_files(av.deleted, av.deleted_at, av.updated_at)
    ),
    claimed.backup_id
  FROM claimed
  CROSS JOIN unreferenced;
END;
$$;

CREATE OR REPLACE FUNCTION public.delta_gc_claim_unsettled(p_limit integer DEFAULT 20)
RETURNS TABLE(path text, referenced boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.path, c.referenced FROM private.delta_gc_claim_unsettled(p_limit, false) AS c
$$;

CREATE FUNCTION private.delta_gc_confirm_deleted(p_paths text[], p_backup_id uuid)
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM public.delta_gc_unsettled_deletes
  WHERE path = ANY(p_paths) AND backup_id IS NOT DISTINCT FROM p_backup_id
$$;

CREATE OR REPLACE FUNCTION public.delta_gc_confirm_deleted(p_paths text[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.delta_gc_confirm_deleted(p_paths, NULL)
$$;

CREATE FUNCTION private.delta_gc_settle(p_path text, p_referenced boolean, p_backup_id uuid)
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  DELETE FROM public.delta_gc_unsettled_deletes
  WHERE path = p_path AND backup_id IS NOT DISTINCT FROM p_backup_id
    AND (NOT p_referenced OR checks >= 2);
  UPDATE public.delta_gc_unsettled_deletes
  SET checks = checks + 1, recorded_at = now()
  WHERE path = p_path AND backup_id IS NOT DISTINCT FROM p_backup_id AND p_referenced;
$$;

CREATE OR REPLACE FUNCTION public.delta_gc_settle(p_path text, p_referenced boolean DEFAULT false)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.delta_gc_settle(p_path, p_referenced, NULL)
$$;

REVOKE ALL ON FUNCTION private.delta_gc_bind_backup(text[], uuid),
  private.delta_gc_claim_unsettled(integer, boolean),
  private.delta_gc_confirm_deleted(text[], uuid),
  private.delta_gc_settle(text, boolean, uuid)
FROM PUBLIC, anon, authenticated;
