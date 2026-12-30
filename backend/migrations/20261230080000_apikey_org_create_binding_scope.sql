-- Record which API key created an org, and stop self-created org bindings from
-- satisfying org.create capability checks. Bindings follow the key's lifetime from
-- 20261230080300 on, once the expiry sync and the stamp trigger exist.

ALTER TABLE public.orgs
  ADD COLUMN IF NOT EXISTS created_via_apikey_rbac_id uuid;

COMMENT ON COLUMN public.orgs.created_via_apikey_rbac_id IS
  'When set, the org was created through POST /organization with this API-key rbac principal; such orgs do not count toward org.create capability.';

-- Renewal looks up the orgs a key created; most orgs keep this NULL.
CREATE INDEX IF NOT EXISTS idx_orgs_created_via_apikey_rbac_id
  ON public.orgs USING btree (created_via_apikey_rbac_id)
  WHERE created_via_apikey_rbac_id IS NOT NULL;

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
