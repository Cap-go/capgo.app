-- Index public.deleted_account (email) and rewrite public.is_not_deleted(character varying)
-- as a STABLE SQL NOT EXISTS check.
--
-- Root cause:
--   - public.deleted_account only had deleted_account_pkey (id) with no index on email.
--   - public.is_not_deleted(email_check character varying) was a VOLATILE PL/pgSQL
--     SELECT count(*) running on every public.users SELECT/INSERT/UPDATE RLS evaluation
--     and on every login/signup probe, forcing a full sequential scan of deleted_account.
--
-- Production rollout:
--   - On small/fresh databases (local, CI, self-host), idx_deleted_account_email builds
--     inline with a 5s lock_timeout.
--   - On large/busy tables (>100k est. rows or >16 MB, or on lock_timeout), inline creation
--     is skipped and scripts/ops/top_queries_concurrent_indexes.sql builds the index with
--     CREATE INDEX CONCURRENTLY without blocking writes.

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  -- Remove any INVALID leftover from an interrupted concurrent build before checking.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_deleted_account_email'
      AND NOT i.indisvalid
  ) THEN
    BEGIN
      DROP INDEX public.idx_deleted_account_email;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline drop of invalid index deleted_account.idx_deleted_account_email because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql';
      RETURN;
    END;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_deleted_account_email'
      AND i.indisvalid
  ) INTO v_valid;

  IF NOT v_valid THEN
    SELECT
      CASE
        WHEN c.reltuples >= 0 THEN c.reltuples::bigint
        ELSE COALESCE(s.n_live_tup, 0)::bigint
      END,
      pg_catalog.pg_relation_size(c.oid)
    INTO v_rows, v_bytes
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    LEFT JOIN pg_catalog.pg_stat_user_tables AS s ON s.relid = c.oid
    WHERE n.nspname = 'public'
      AND c.relname = 'deleted_account';

    IF COALESCE(v_rows, 0) > 100000
       OR COALESCE(v_bytes, 0) > 16777216 THEN
      RAISE NOTICE 'Skipping inline build of deleted_account.idx_deleted_account_email (% est. rows > 100000 or % bytes > 16777216). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_rows, v_bytes;
    ELSE
      BEGIN
        CREATE INDEX IF NOT EXISTS idx_deleted_account_email
          ON public.deleted_account USING btree (email);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of deleted_account.idx_deleted_account_email because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
      END;

      BEGIN
        ANALYZE public.deleted_account;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping ANALYZE public.deleted_account because lock acquisition timed out';
      END;
    END IF;
  END IF;
END
$$;

-- Preserves exact signature, CALLED ON NULL INPUT (NULL -> true), case-sensitive
-- equality, SECURITY DEFINER, empty search_path, owner, and existing EXECUTE grants.
CREATE OR REPLACE FUNCTION public.is_not_deleted(email_check character varying)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM "public"."deleted_account" AS da
    WHERE da.email = email_check
  );
$$;
