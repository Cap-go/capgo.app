-- Storage is billed from daily_storage_hourly. These snapshot-based readers
-- and one-off backfill helpers have no callers left.
DROP FUNCTION IF EXISTS public.get_total_storage_size_org(uuid);
DROP FUNCTION IF EXISTS public.get_total_app_storage_size_orgs(uuid, character varying);
DROP FUNCTION IF EXISTS public.backfill_missing_storage_lifetimes();
DROP FUNCTION IF EXISTS public.close_orphaned_storage_lifetimes();
