-- Keep audit logs for 90 days, as listed on the pricing page. Retention was lowered from 90 to
-- 30 days in 20260722082019 (now part of the baseline). Only the cutoff changes.
CREATE OR REPLACE FUNCTION public.cleanup_old_audit_logs() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  cutoff timestamptz := pg_catalog.now() - INTERVAL '90 days';
  batch_size integer := 5000;
  max_batches integer := 40;
  batch_no integer := 0;
  deleted_batch integer;
  deleted_total bigint := 0;
BEGIN
  LOOP
    batch_no := batch_no + 1;
    EXIT WHEN batch_no > max_batches;

    DELETE FROM public.audit_logs
    WHERE ctid IN (
      SELECT ctid
      FROM public.audit_logs
      WHERE created_at < cutoff
      LIMIT batch_size
    );

    GET DIAGNOSTICS deleted_batch = ROW_COUNT;
    deleted_total := deleted_total + deleted_batch;
    EXIT WHEN deleted_batch = 0;
  END LOOP;

  RAISE NOTICE 'cleanup_old_audit_logs: deleted=% max_batches=%', deleted_total, max_batches;
END;
$$;
