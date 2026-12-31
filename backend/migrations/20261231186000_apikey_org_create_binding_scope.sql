-- Record which API key created an org, and stop self-created org bindings from
-- satisfying org.create capability checks. Bindings follow the key's lifetime from
-- 20261231186300 on, once the expiry sync and the stamp trigger exist.

ALTER TABLE public.orgs
  ADD COLUMN IF NOT EXISTS created_via_apikey_rbac_id uuid;

COMMENT ON COLUMN public.orgs.created_via_apikey_rbac_id IS
  'When set, the org was created through POST /organization with this API-key rbac principal; such orgs do not count toward org.create capability.';

-- Renewal looks up the orgs a key created; most orgs keep this NULL.
CREATE INDEX IF NOT EXISTS idx_orgs_created_via_apikey_rbac_id
  ON public.orgs USING btree (created_via_apikey_rbac_id)
  WHERE created_via_apikey_rbac_id IS NOT NULL;

-- The audit trigger names every audited orgs column (20261230150500): add the new one.
CREATE OR REPLACE TRIGGER audit_orgs_update_trigger
AFTER UPDATE ON public.orgs
FOR EACH ROW
WHEN (
    old.id IS DISTINCT FROM new.id
    OR old.created_by IS DISTINCT FROM new.created_by
    OR old.created_at IS DISTINCT FROM new.created_at
    OR old.logo IS DISTINCT FROM new.logo
    OR old.name IS DISTINCT FROM new.name
    OR old.management_email IS DISTINCT FROM new.management_email
    OR old.customer_id IS DISTINCT FROM new.customer_id
    OR old.last_stats_updated_at IS DISTINCT FROM new.last_stats_updated_at
    OR old.enforcing_2fa IS DISTINCT FROM new.enforcing_2fa
    OR old.email_preferences IS DISTINCT FROM new.email_preferences
    OR old.password_policy_config IS DISTINCT FROM new.password_policy_config
    OR old.enforce_hashed_api_keys IS DISTINCT FROM new.enforce_hashed_api_keys
    OR old.require_apikey_expiration
    IS DISTINCT FROM new.require_apikey_expiration
    OR old.max_apikey_expiration_days
    IS DISTINCT FROM new.max_apikey_expiration_days
    OR old.enforce_encrypted_bundles
    IS DISTINCT FROM new.enforce_encrypted_bundles
    OR old.required_encryption_key IS DISTINCT FROM new.required_encryption_key
    OR old.has_usage_credits IS DISTINCT FROM new.has_usage_credits
    OR old.website IS DISTINCT FROM new.website
    OR old.onboarding IS DISTINCT FROM new.onboarding
    OR old.auto_top_up_enabled IS DISTINCT FROM new.auto_top_up_enabled
    OR old.auto_top_up_threshold IS DISTINCT FROM new.auto_top_up_threshold
    OR old.auto_top_up_last_attempt_at
    IS DISTINCT FROM new.auto_top_up_last_attempt_at
    OR old.support_channel_type IS DISTINCT FROM new.support_channel_type
    OR old.support_channel_url IS DISTINCT FROM new.support_channel_url
    OR old.support_channel_set_at IS DISTINCT FROM new.support_channel_set_at
    OR old.auto_top_up_monthly_limit
    IS DISTINCT FROM new.auto_top_up_monthly_limit
    OR old.signup_plugin IS DISTINCT FROM new.signup_plugin
    OR old.default_channels_enabled
    IS DISTINCT FROM new.default_channels_enabled
    OR old.created_via_apikey_rbac_id
    IS DISTINCT FROM new.created_via_apikey_rbac_id
    OR (
        old.updated_at IS NOT DISTINCT FROM new.updated_at
        AND old.stats_updated_at IS NOT DISTINCT FROM new.stats_updated_at
        AND old.stats_refresh_requested_at
        IS NOT DISTINCT FROM new.stats_refresh_requested_at
    )
)
EXECUTE FUNCTION public.audit_log_trigger();

CREATE OR REPLACE FUNCTION public.apikey_has_current_org_create_capability(p_apikey_rbac_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM public.role_bindings AS rb
    INNER JOIN public.roles AS r ON r.id = rb.role_id
    INNER JOIN public.orgs AS o ON o.id = rb.org_id
    WHERE rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = p_apikey_rbac_id
      AND rb.scope_type = public.rbac_scope_org()
      AND r.scope_type = public.rbac_scope_org()
      AND (
        rb.expires_at IS NULL
        OR rb.expires_at > pg_catalog.now()
      )
      AND r.name IN (
        public.rbac_role_org_super_admin(),
        public.rbac_role_org_admin()
      )
      AND o.created_via_apikey_rbac_id IS DISTINCT FROM p_apikey_rbac_id
  )
$fn$;

COMMENT ON FUNCTION public.apikey_has_current_org_create_capability(uuid) IS
  'True when the API key still has a current org-scoped admin binding outside orgs it created via org.create.';
