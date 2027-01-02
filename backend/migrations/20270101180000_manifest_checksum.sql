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

-- Keep the existing identity and encryption checks. A manifest is written
-- during r2-direct staging and becomes immutable with the completed bundle.
CREATE OR REPLACE FUNCTION public.check_encrypted_bundle_on_insert()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  org_id uuid;
  org_enforcing boolean;
  org_required_key varchar(21);
  bundle_is_encrypted boolean;
  bundle_key_id varchar(20);
  bundle_upload_complete boolean;
  bundle_identity_locked boolean;
  is_r2_direct_finalize boolean;
  r2_direct_manifest_err constant text :=
    'r2_direct_manifest_jsonb: Use POST /private/set_manifest for in-progress '
    || 'r2-direct uploads instead of app_versions.manifest jsonb.';
BEGIN
  IF TG_OP = 'INSERT'
    AND NEW.storage_provider = 'r2-direct'
    AND NEW.manifest IS NOT NULL
  THEN
    PERFORM public.pg_log('deny: BUNDLE_CONTENT_LOCKED_TRIGGER',
      pg_catalog.jsonb_build_object(
        'org_id', NEW.owner_org,
        'app_id', NEW.app_id,
        'version_name', NEW.name,
        'user_id', NEW.user_id,
        'old_storage_provider', NULL,
        'new_storage_provider', NEW.storage_provider,
        'reason', 'r2_direct_manifest_jsonb'
      ));
    RAISE EXCEPTION '%', r2_direct_manifest_err;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF pg_catalog.current_setting('capgo.reclaim_manifest_null', true) = 'on'
      AND NEW.manifest IS NULL
      AND OLD.manifest IS NOT NULL
      AND NEW.native_packages IS NOT DISTINCT FROM OLD.native_packages
      AND NEW.name IS NOT DISTINCT FROM OLD.name
      AND NEW.app_id IS NOT DISTINCT FROM OLD.app_id
      AND NEW.session_key IS NOT DISTINCT FROM OLD.session_key
      AND NEW.key_id IS NOT DISTINCT FROM OLD.key_id
      AND NEW.storage_provider IS NOT DISTINCT FROM OLD.storage_provider
      AND NEW.r2_path IS NOT DISTINCT FROM OLD.r2_path
      AND NEW.external_url IS NOT DISTINCT FROM OLD.external_url
      AND NEW.checksum IS NOT DISTINCT FROM OLD.checksum
      AND NEW.manifest_checksum IS NOT DISTINCT FROM OLD.manifest_checksum
    THEN
      RETURN NEW;
    END IF;

    IF NEW.manifest IS NULL
      AND OLD.manifest IS NOT NULL
      AND public.app_version_manifest_jsonb_unmigrated(OLD.id, OLD.manifest)
    THEN
      RAISE EXCEPTION '%',
        'bundle_manifest_not_migrated: Cannot clear app_versions.manifest '
        || 'until every entry exists in public.manifest.';
    END IF;

    bundle_upload_complete := OLD.storage_provider IS DISTINCT FROM 'r2-direct';

    IF bundle_upload_complete
      AND (
        NEW.name IS DISTINCT FROM OLD.name
        OR NEW.app_id IS DISTINCT FROM OLD.app_id
        OR NEW.session_key IS DISTINCT FROM OLD.session_key
        OR NEW.key_id IS DISTINCT FROM OLD.key_id
        OR NEW.storage_provider IS DISTINCT FROM OLD.storage_provider
        OR NEW.r2_path IS DISTINCT FROM OLD.r2_path
        OR NEW.external_url IS DISTINCT FROM OLD.external_url
        OR NEW.checksum IS DISTINCT FROM OLD.checksum
        OR NEW.manifest_checksum IS DISTINCT FROM OLD.manifest_checksum
        OR (NEW.manifest IS DISTINCT FROM OLD.manifest AND NEW.manifest IS NOT NULL)
        OR (
          NEW.manifest IS NULL
          AND OLD.manifest IS NOT NULL
          AND public.app_version_manifest_jsonb_unmigrated(OLD.id, OLD.manifest)
        )
        OR NEW.native_packages IS DISTINCT FROM OLD.native_packages
      )
    THEN
      PERFORM public.pg_log('deny: BUNDLE_CONTENT_LOCKED_TRIGGER',
        pg_catalog.jsonb_build_object(
          'org_id', OLD.owner_org,
          'app_id', OLD.app_id,
          'version_name', OLD.name,
          'user_id', OLD.user_id,
          'old_storage_provider', OLD.storage_provider,
          'new_storage_provider', NEW.storage_provider,
          'reason', 'bundle_upload_complete'
        ));
      RAISE EXCEPTION '%',
        'bundle_already_ready: Bundle content cannot be changed '
        || 'after upload is complete. Upload a new bundle instead.';
    END IF;

    -- In-progress r2-direct uploads must use POST /private/set_manifest.
    IF OLD.storage_provider = 'r2-direct'
      AND NEW.manifest IS DISTINCT FROM OLD.manifest
      AND NEW.manifest IS NOT NULL
    THEN
      PERFORM public.pg_log('deny: BUNDLE_CONTENT_LOCKED_TRIGGER',
        pg_catalog.jsonb_build_object(
          'org_id', OLD.owner_org,
          'app_id', OLD.app_id,
          'version_name', OLD.name,
          'user_id', OLD.user_id,
          'old_storage_provider', OLD.storage_provider,
          'new_storage_provider', NEW.storage_provider,
          'reason', 'r2_direct_manifest_jsonb'
        ));
      RAISE EXCEPTION '%', r2_direct_manifest_err;
    END IF;

    -- CLI/TUS creates r2-direct rows with checksum before
    -- finalize. Lock identity fields after first set (checksum/session_key/
    -- key_id); still allow r2_path writes and the one-shot finalize
    -- (r2-direct -> r2). Blank-checksum in-progress rows stay writable for
    -- upload completion; channel linkage is not the freeze gate.
    -- r2_path stays mutable while storage_provider = r2-direct (even when
    -- channel-linked) so finalize can set the object key; only checksum,
    -- session_key, and key_id are identity-locked here.
    IF OLD.storage_provider = 'r2-direct' THEN
      bundle_identity_locked := (
        NULLIF(BTRIM(COALESCE(OLD.checksum, '')), '') IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(OLD.session_key, '')), '') IS NOT NULL
        OR NULLIF(BTRIM(COALESCE(OLD.key_id, '')), '') IS NOT NULL
      );

      is_r2_direct_finalize := (
        NEW.storage_provider = 'r2'
        AND NEW.name IS NOT DISTINCT FROM OLD.name
        AND NEW.app_id IS NOT DISTINCT FROM OLD.app_id
        AND NEW.session_key IS NOT DISTINCT FROM OLD.session_key
        AND NEW.key_id IS NOT DISTINCT FROM OLD.key_id
        AND NEW.checksum IS NOT DISTINCT FROM OLD.checksum
        AND NEW.external_url IS NOT DISTINCT FROM OLD.external_url
        AND NEW.native_packages IS NOT DISTINCT FROM OLD.native_packages
      );

      IF bundle_identity_locked
        AND (
          NEW.name IS DISTINCT FROM OLD.name
          OR NEW.app_id IS DISTINCT FROM OLD.app_id
          OR NEW.session_key IS DISTINCT FROM OLD.session_key
          OR NEW.key_id IS DISTINCT FROM OLD.key_id
          OR NEW.checksum IS DISTINCT FROM OLD.checksum
          OR NEW.external_url IS DISTINCT FROM OLD.external_url
          OR NEW.native_packages IS DISTINCT FROM OLD.native_packages
          OR (
            NEW.storage_provider IS DISTINCT FROM OLD.storage_provider
            AND NOT is_r2_direct_finalize
          )
        )
      THEN
        PERFORM public.pg_log('deny: BUNDLE_CONTENT_LOCKED_TRIGGER',
          pg_catalog.jsonb_build_object(
            'org_id', OLD.owner_org,
            'app_id', OLD.app_id,
            'version_name', OLD.name,
            'user_id', OLD.user_id,
            'old_storage_provider', OLD.storage_provider,
            'new_storage_provider', NEW.storage_provider,
            'reason', 'r2_direct_identity_locked'
          ));
        RAISE EXCEPTION '%',
          'bundle_identity_locked: Bundle identity fields cannot be changed '
          || 'after checksum, session_key, or key_id are first set during upload.';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
    AND NEW.session_key IS NOT DISTINCT FROM OLD.session_key
    AND NEW.key_id IS NOT DISTINCT FROM OLD.key_id
    AND NEW.name IS NOT DISTINCT FROM OLD.name
    AND NEW.app_id IS NOT DISTINCT FROM OLD.app_id
    AND NEW.storage_provider IS NOT DISTINCT FROM OLD.storage_provider
    AND NEW.r2_path IS NOT DISTINCT FROM OLD.r2_path
    AND NEW.external_url IS NOT DISTINCT FROM OLD.external_url
    AND NEW.checksum IS NOT DISTINCT FROM OLD.checksum
    AND NEW.manifest_checksum IS NOT DISTINCT FROM OLD.manifest_checksum
    AND NEW.native_packages IS NOT DISTINCT FROM OLD.native_packages
    AND (
      NEW.manifest IS NOT DISTINCT FROM OLD.manifest
      OR (
        NEW.manifest IS NULL
        AND OLD.manifest IS NOT NULL
        AND NOT public.app_version_manifest_jsonb_unmigrated(OLD.id, OLD.manifest)
      )
    )
  THEN
    RETURN NEW;
  END IF;

  SELECT apps.owner_org INTO org_id
  FROM public.apps
  WHERE apps.app_id = NEW.app_id;

  IF org_id IS NULL THEN
    org_id := NEW.owner_org;
  END IF;

  IF org_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT enforce_encrypted_bundles, required_encryption_key
  INTO org_enforcing, org_required_key
  FROM public.orgs
  WHERE id = org_id;

  IF org_enforcing IS NULL OR org_enforcing = false THEN
    RETURN NEW;
  END IF;

  bundle_is_encrypted := public.is_bundle_encrypted(NEW.session_key);
  bundle_key_id := NULLIF(pg_catalog.btrim(NEW.key_id), '')::varchar(20);

  IF NOT bundle_is_encrypted THEN
    PERFORM public.pg_log('deny: ORG_REQUIRES_ENCRYPTED_BUNDLES_TRIGGER',
      pg_catalog.jsonb_build_object(
        'org_id', org_id,
        'app_id', NEW.app_id,
        'version_name', NEW.name,
        'user_id', NEW.user_id,
        'reason', 'not_encrypted'
      ));
    RAISE EXCEPTION '%',
      'encryption_required: This organization requires all bundles to be '
      || 'encrypted. Please upload an encrypted bundle with a session_key.';
  END IF;

  IF org_required_key IS NOT NULL AND org_required_key <> '' THEN
    IF bundle_key_id IS NULL THEN
      PERFORM public.pg_log('deny: ORG_REQUIRES_SPECIFIC_ENCRYPTION_KEY_TRIGGER',
        pg_catalog.jsonb_build_object(
          'org_id', org_id,
          'app_id', NEW.app_id,
          'version_name', NEW.name,
          'user_id', NEW.user_id,
          'required_key', org_required_key,
          'bundle_key_id', bundle_key_id,
          'reason', 'missing_key_id'
        ));
      RAISE EXCEPTION '%',
        'encryption_key_required: This organization requires bundles to be '
        || 'encrypted with a specific key. The uploaded bundle does not have '
        || 'a key_id.';
    END IF;

    IF NOT (
      bundle_key_id = pg_catalog.left(org_required_key, 20)
      OR pg_catalog.left(bundle_key_id, pg_catalog.length(org_required_key)) = org_required_key
    ) THEN
      PERFORM public.pg_log('deny: ORG_REQUIRES_SPECIFIC_ENCRYPTION_KEY_TRIGGER',
        pg_catalog.jsonb_build_object(
          'org_id', org_id,
          'app_id', NEW.app_id,
          'version_name', NEW.name,
          'user_id', NEW.user_id,
          'required_key', org_required_key,
          'bundle_key_id', bundle_key_id,
          'reason', 'key_mismatch'
        ));
      RAISE EXCEPTION '%',
        'encryption_key_mismatch: This organization requires bundles to be '
        || 'encrypted with a specific key. The uploaded bundle was encrypted '
        || 'with a different key.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER enforce_encrypted_bundle_trigger
BEFORE INSERT OR UPDATE OF
name, app_id, session_key, key_id, storage_provider, r2_path, external_url,
checksum, manifest_checksum, manifest, native_packages
ON public.app_versions
FOR EACH ROW EXECUTE FUNCTION public.check_encrypted_bundle_on_insert();
