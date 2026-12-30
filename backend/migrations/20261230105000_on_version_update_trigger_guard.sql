-- Guard on_version_update so bookkeeping-only updates (manifest_count,
-- owner_org, native_packages, comment, link, manifest -> NULL) skip detoasting
-- NEW/OLD into jsonb and skip redundant pgmq.send + Durable Object + R2 work.
-- Preserves every transition on_version_update.ts handles, plus sweeper and
-- reclaim retries of deleted versions with pending manifest cleanup.
DROP TRIGGER IF EXISTS on_version_update ON public.app_versions;

CREATE TRIGGER on_version_update
AFTER UPDATE ON public.app_versions
FOR EACH ROW
WHEN (
    new.deleted IS DISTINCT FROM old.deleted
    OR new.deleted_at IS DISTINCT FROM old.deleted_at
    OR new.r2_path IS DISTINCT FROM old.r2_path
    OR new.storage_provider IS DISTINCT FROM old.storage_provider
    OR new.checksum IS DISTINCT FROM old.checksum
    OR new.external_url IS DISTINCT FROM old.external_url
    OR new.session_key IS DISTINCT FROM old.session_key
    OR (
        new.manifest IS NOT NULL
        AND new.manifest IS DISTINCT FROM old.manifest
    )
    OR (
        old.deleted IS TRUE
        AND new.deleted IS TRUE
        AND new.updated_at IS DISTINCT FROM old.updated_at
        AND (new.manifest_count > 0 OR new.manifest IS NOT NULL)
        AND new.manifest_count >= old.manifest_count
        AND new.owner_org IS NOT DISTINCT FROM old.owner_org
        AND NOT (old.manifest IS NOT NULL AND new.manifest IS NULL)
    )
)
EXECUTE FUNCTION public.trigger_http_queue_post_to_function(
    'on_version_update'
);
