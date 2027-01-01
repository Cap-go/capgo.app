ALTER TABLE public.app_versions ADD COLUMN IF NOT EXISTS manifest_checksum text;

CREATE OR REPLACE TRIGGER audit_app_versions_update_trigger
AFTER UPDATE ON public.app_versions
FOR EACH ROW
WHEN (
    old.id IS DISTINCT FROM new.id
    OR old.created_at IS DISTINCT FROM new.created_at
    OR old.app_id IS DISTINCT FROM new.app_id
    OR old.name IS DISTINCT FROM new.name
    OR old.deleted IS DISTINCT FROM new.deleted
    OR old.external_url IS DISTINCT FROM new.external_url
    OR old.checksum IS DISTINCT FROM new.checksum
    OR old.manifest_checksum IS DISTINCT FROM new.manifest_checksum
    OR old.session_key IS DISTINCT FROM new.session_key
    OR old.min_update_version IS DISTINCT FROM new.min_update_version
    OR old.native_packages IS DISTINCT FROM new.native_packages
    OR old.owner_org IS DISTINCT FROM new.owner_org
    OR old.user_id IS DISTINCT FROM new.user_id
    OR old.link IS DISTINCT FROM new.link
    OR old.comment IS DISTINCT FROM new.comment
    OR old.key_id IS DISTINCT FROM new.key_id
    OR old.cli_version IS DISTINCT FROM new.cli_version
    OR old.deleted_at IS DISTINCT FROM new.deleted_at
    OR old.created_by_apikey_rbac_id
    IS DISTINCT FROM new.created_by_apikey_rbac_id
)
EXECUTE FUNCTION public.audit_log_trigger();
