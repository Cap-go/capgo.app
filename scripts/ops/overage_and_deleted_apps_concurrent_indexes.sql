-- Zero-downtime concurrent index rollout for migration:
--   20261230152000_overage_deleted_apps_indexes_and_sync_union.sql
--
-- Run outside a transaction (CREATE INDEX CONCURRENTLY cannot run inside a
-- transaction block), e.g.:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f scripts/ops/overage_and_deleted_apps_concurrent_indexes.sql
--
-- If a previous concurrent build failed and left an INVALID index behind,
-- inspect and drop it concurrently before re-running:
--   SELECT ns.nspname, idx.relname, i.indisvalid
--   FROM pg_catalog.pg_index AS i
--   JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
--   JOIN pg_catalog.pg_namespace AS ns ON ns.oid = idx.relnamespace
--   WHERE ns.nspname = 'public'
--     AND idx.relname IN (
--       'idx_usage_overage_events_org_metric_cycle_created',
--       'idx_deleted_apps_owner_org_app_id'
--     );
--
--   DROP INDEX CONCURRENTLY IF EXISTS
--     public.idx_usage_overage_events_org_metric_cycle_created;
--   DROP INDEX CONCURRENTLY IF EXISTS
--     public.idx_deleted_apps_owner_org_app_id;

CREATE INDEX CONCURRENTLY IF NOT EXISTS
idx_usage_overage_events_org_metric_cycle_created
ON public.usage_overage_events USING btree (
    org_id,
    metric,
    billing_cycle_start,
    billing_cycle_end,
    created_at DESC
);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_deleted_apps_owner_org_app_id
ON public.deleted_apps USING btree (owner_org, app_id);

ANALYZE public.usage_overage_events;
ANALYZE public.deleted_apps;
