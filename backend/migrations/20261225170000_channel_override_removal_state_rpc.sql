-- Keep the channel override panel's removal state consistent: one statement
-- returns whether the caller may read the overrides of a channel and whether
-- one override is still stored.
--
-- The override is read directly, not through the table's row filter, so a
-- change of the caller's permission can never make a stored row look absent.
-- rbac_check_permission calls VOLATILE helpers (rbac_has_permission,
-- rbac_resolve_permission_scope), which may read newer data than the statement
-- snapshot. That only decides if row_exists is returned, never its value.
CREATE FUNCTION public.get_channel_permission_override_state(
  p_app_id character varying,
  p_channel_id bigint,
  p_principal_type text,
  p_principal_id uuid,
  p_permission_key text
) RETURNS TABLE (can_read boolean, row_exists boolean)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
  WITH caller AS MATERIALIZED (
    -- The channel decides the app: no row when p_app_id is not its app.
    SELECT COALESCE(
      (
        SELECT public.rbac_check_permission(
          public.rbac_perm_app_update_user_roles(),
          apps.owner_org,
          apps.app_id,
          NULL::bigint
        )
        FROM public.channels
        INNER JOIN public.apps ON apps.app_id = channels.app_id
        WHERE channels.id = p_channel_id
          AND channels.app_id = p_app_id
      ),
      false
    ) AS allowed
  )
  SELECT
    caller.allowed AS can_read,
    CASE WHEN caller.allowed THEN EXISTS (
      SELECT 1
      FROM public.channel_permission_overrides AS overrides
      WHERE overrides.principal_type = p_principal_type
        AND overrides.principal_id = p_principal_id
        AND overrides.channel_id = p_channel_id
        AND overrides.permission_key = p_permission_key
    ) END AS row_exists
  FROM caller
$$;

ALTER FUNCTION public.get_channel_permission_override_state(
  character varying, bigint, text, uuid, text
) OWNER TO postgres;

COMMENT ON FUNCTION public.get_channel_permission_override_state(
  character varying, bigint, text, uuid, text
) IS
'State of one stored channel permission override for the console panel. Always returns one row. can_read: the caller has app.update_user_roles on the app of the channel, and that app is p_app_id. row_exists: the override is stored, or NULL when can_read is false.';

REVOKE ALL ON FUNCTION public.get_channel_permission_override_state(
  character varying, bigint, text, uuid, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_channel_permission_override_state(
  character varying, bigint, text, uuid, text
) TO authenticated, service_role;
