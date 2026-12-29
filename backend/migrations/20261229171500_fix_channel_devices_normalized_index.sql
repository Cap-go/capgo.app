-- Replace idx_channel_devices_app_normalized_device_id (app_id, lower(btrim(device_id)))
-- with idx_channel_devices_normalized_device_id_app (lower(btrim(device_id)), app_id).
--
-- Reason: putting app_id first caused exact-match SELECT queries
-- (WHERE device_id = ANY($1) AND app_id = $2) to pick the expression index over
-- channel_devices_app_id_device_id_key in production (58% of calls, p50 0.28ms -> 4.07ms).
-- Flipping the column order prevents exact-match app_id+device_id queries from selecting
-- it while keeping case/whitespace-normalized override deletes fast via BitmapOr.
--
-- On large/busy tables, build concurrently and swap via scripts/ops/top_queries_concurrent_indexes.sql.

DO $$
DECLARE
  v_rows bigint;
  v_bytes bigint;
  v_valid boolean;
BEGIN
  SET LOCAL lock_timeout = '5s';

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_channel_devices_normalized_device_id_app'
      AND NOT i.indisvalid
  ) THEN
    BEGIN
      DROP INDEX public.idx_channel_devices_normalized_device_id_app;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline drop of invalid index channel_devices.idx_channel_devices_normalized_device_id_app because lock acquisition timed out; handle via scripts/ops/top_queries_concurrent_indexes.sql';
      RETURN;
    END;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_channel_devices_normalized_device_id_app'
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
      AND c.relname = 'channel_devices';

    IF COALESCE(v_rows, 0) > 250000
       OR COALESCE(v_bytes, 0) > 33554432 THEN
      RAISE NOTICE 'Skipping inline build of channel_devices.idx_channel_devices_normalized_device_id_app (% est. rows > 250000 or % bytes > 33554432). Build concurrently via scripts/ops/top_queries_concurrent_indexes.sql',
        v_rows, v_bytes;
    ELSE
      BEGIN
        CREATE INDEX IF NOT EXISTS idx_channel_devices_normalized_device_id_app
          ON public.channel_devices USING btree (pg_catalog.lower(pg_catalog.btrim(device_id, E' \t\r\n')), app_id);
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping inline build of channel_devices.idx_channel_devices_normalized_device_id_app because lock acquisition timed out; build concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
      END;

      BEGIN
        ANALYZE public.channel_devices;
      EXCEPTION WHEN lock_not_available THEN
        RAISE NOTICE 'Skipping ANALYZE public.channel_devices because lock acquisition timed out';
      END;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS idx
    JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
    JOIN pg_catalog.pg_index AS i ON i.indexrelid = idx.oid
    WHERE ns.nspname = 'public'
      AND idx.relname = 'idx_channel_devices_normalized_device_id_app'
      AND i.indisvalid
  ) THEN
    BEGIN
      DROP INDEX IF EXISTS public.idx_channel_devices_app_normalized_device_id;
    EXCEPTION WHEN lock_not_available THEN
      RAISE NOTICE 'Skipping inline drop of idx_channel_devices_app_normalized_device_id because lock acquisition timed out; drop concurrently via scripts/ops/top_queries_concurrent_indexes.sql';
    END;
  END IF;
END
$$;
