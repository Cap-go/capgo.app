-- GET /app needs only the set of gids from get_orgs_v6(). Keep the actor
-- intersection: get_user_org_ids() alone can include key grants the owner
-- no longer has. The subsequent apps SELECT still runs under the key's RLS.
CREATE FUNCTION public.get_app_list_org_ids() RETURNS TABLE(gid uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := public.request_actor_user_id();
BEGIN
  IF v_user_id IS NULL THEN
    IF public.get_apikey_header() IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid API key provided';
    END IF;
    RAISE EXCEPTION 'No authentication provided - API key or valid session required';
  END IF;

  RETURN QUERY
  -- Mirror get_orgs_v7(uuid)'s user_orgs without building its billing,
  -- credit and app-count rows. Both direct and group bindings can point
  -- at an app or channel whose current owner differs from rb.org_id.
  WITH actor_bindings AS (
    SELECT rb.org_id, rb.app_id, rb.channel_id, rb.role_id, rb.scope_type, rb.principal_type
    FROM public.role_bindings rb
    WHERE rb.principal_type = public.rbac_principal_user()
      AND rb.principal_id = v_user_id
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
    UNION ALL
    SELECT rb.org_id, rb.app_id, rb.channel_id, rb.role_id, rb.scope_type, rb.principal_type
    FROM public.group_members gm
    JOIN public.role_bindings rb ON rb.principal_id = gm.group_id
    WHERE rb.principal_type = public.rbac_principal_group()
      AND gm.user_id = v_user_id
      AND (rb.expires_at IS NULL OR rb.expires_at > now())
  ),
  actor_orgs AS (
    -- Only assignable org roles qualify directly. v7 also includes the
    -- recorded org of every live group binding, regardless of scope.
    SELECT b.org_id
    FROM actor_bindings b
    JOIN public.roles r ON r.id = b.role_id AND r.scope_type = b.scope_type
    WHERE b.scope_type = public.rbac_scope_org() AND r.is_assignable
    UNION
    SELECT b.org_id FROM actor_bindings b
    WHERE b.principal_type = public.rbac_principal_group()
    UNION
    SELECT a.owner_org FROM actor_bindings b
    JOIN public.apps a ON a.id = b.app_id
    UNION
    SELECT a.owner_org FROM actor_bindings b
    JOIN public.channels ch ON ch.rbac_id = b.channel_id
    JOIN public.apps a ON a.app_id = ch.app_id
    UNION
    SELECT ou.org_id FROM public.org_users ou
    WHERE ou.user_id = v_user_id AND ou.is_invite IS TRUE
  )
  SELECT o.id
  FROM public.orgs o
  JOIN actor_orgs actor ON actor.org_id = o.id
  JOIN public.get_user_org_ids() allowed ON allowed.org_id = o.id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_app_list_org_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_app_list_org_ids() TO anon, authenticated, service_role;
