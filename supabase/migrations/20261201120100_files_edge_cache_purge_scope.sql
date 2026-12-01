-- The files_edge_cache snippet keeps copies of device bundle files in every
-- data center under the capgo-files-v1-<app> tag. Deleting a bundle queues a
-- 'files' purge for its app through the same durable purge queue.
ALTER TABLE public.updates_cache_purge_pending
DROP CONSTRAINT updates_cache_purge_pending_scope_check;

ALTER TABLE public.updates_cache_purge_pending
ADD CONSTRAINT updates_cache_purge_pending_scope_check CHECK (
    scope IN ('app', 'versions', 'plugin_state', 'files')
);
