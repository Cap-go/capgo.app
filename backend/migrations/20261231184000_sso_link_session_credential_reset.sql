-- SSO account-linking and email-change state.
--
-- 1. user_security.sessions_valid_after: access tokens issued at or before this
--    time are refused by the API. Set when an account is converted to SSO.
-- 2. The mailbox verification state is cleared when the auth email changes.
-- 3. invite_user_to_org_rbac resolves an email shared by two accounts to the
--    SSO account.

ALTER TABLE public.user_security
  ADD COLUMN IF NOT EXISTS sessions_valid_after timestamptz;

COMMENT ON COLUMN public.user_security.sessions_valid_after IS
  'Access tokens issued at or before this time are refused. NULL accepts every unexpired token.';

CREATE OR REPLACE FUNCTION public.reset_email_verification_on_change() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  UPDATE public.user_security
  SET email_otp_verified_at = NULL,
      updated_at = pg_catalog.now()
  WHERE user_security.user_id = NEW.id
    AND user_security.email_otp_verified_at IS NOT NULL;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.reset_email_verification_on_change() OWNER TO postgres;

COMMENT ON FUNCTION public.reset_email_verification_on_change() IS
  'Clears the mailbox verification state of an account when its auth email changes.';

REVOKE ALL ON FUNCTION public.reset_email_verification_on_change() FROM PUBLIC, anon, authenticated;

-- auth_cf.users is a view of auth.users where no GoTrue runs on auth_cf
-- (local development, CI): the trigger follows the table, as in the baseline.
DO $$
DECLARE
  v_users_schema text := 'auth_cf';
BEGIN
  IF (SELECT relkind FROM pg_catalog.pg_class WHERE oid = 'auth_cf.users'::regclass) = 'v' THEN
    v_users_schema := 'auth';
  END IF;

  EXECUTE format('DROP TRIGGER IF EXISTS reset_email_verification_on_change ON %I.users', v_users_schema);
  EXECUTE format(
    'CREATE TRIGGER reset_email_verification_on_change AFTER UPDATE OF email ON %I.users FOR EACH ROW WHEN (lower(OLD.email) IS DISTINCT FROM lower(NEW.email)) EXECUTE FUNCTION public.reset_email_verification_on_change()',
    v_users_schema
  );
END
$$;

CREATE OR REPLACE FUNCTION public.invite_user_to_org_rbac(email character varying, org_id uuid, role_name text)
 RETURNS character varying
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  org record;
  invited_user record;
  current_record record;
  current_tmp_user record;
  role_id uuid;
  role_priority integer;
  caller_max_priority integer := 0;
  api_key_text text;
  api_key_row public.apikeys%ROWTYPE;
  v_granted_by uuid;
  v_principal_type text;
  v_principal_id uuid;
BEGIN
  -- FOR KEY SHARE keeps the organization row from being deleted before the
  -- organization lock below is taken, so this lookup cannot deadlock with an
  -- organization delete.
  SELECT * INTO org FROM public.orgs WHERE public.orgs.id = invite_user_to_org_rbac.org_id
  FOR KEY SHARE;
  IF org IS NULL THEN
    RETURN 'NO_ORG';
  END IF;

  -- Same organization lock as role-binding writes, so the sponsor check below
  -- and the inserts see one consistent set of bindings.
  PERFORM public.lock_rbac_orgs(invite_user_to_org_rbac.org_id);

  SELECT r.id, r.priority_rank INTO role_id, role_priority
  FROM public.roles r
  WHERE r.name = invite_user_to_org_rbac.role_name
    AND r.scope_type = public.rbac_scope_org()
    AND r.is_assignable = true
  LIMIT 1;

  IF role_id IS NULL THEN
    RETURN 'ROLE_NOT_FOUND';
  END IF;

  SELECT public.get_apikey_header() INTO api_key_text;
  IF api_key_text IS NOT NULL AND auth.uid() IS NULL THEN
    SELECT * INTO api_key_row FROM public.find_apikey_by_value(api_key_text) LIMIT 1;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_granted_by := auth.uid();
    v_principal_type := public.rbac_principal_user();
    v_principal_id := auth.uid();
  ELSIF api_key_text IS NOT NULL THEN
  -- Same sponsor as the role_bindings trigger: the owner of the request API key.
    v_granted_by := api_key_row.user_id;
    v_principal_type := public.rbac_principal_apikey();
    v_principal_id := api_key_row.rbac_id;
  ELSE
    v_granted_by := auth.uid();
    v_principal_type := public.rbac_principal_user();
    v_principal_id := auth.uid();
  END IF;

  IF invite_user_to_org_rbac.role_name = public.rbac_role_org_super_admin() THEN
    IF NOT public.rbac_check_permission_direct(public.rbac_perm_org_update_user_roles(), auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text) THEN
      RETURN 'NO_RIGHTS';
    END IF;
  ELSE
    IF NOT public.rbac_check_permission_direct(public.rbac_perm_org_invite_user(), auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text) THEN
      RETURN 'NO_RIGHTS';
    END IF;
  END IF;

  IF v_principal_id IS NULL THEN
    RETURN 'NO_RIGHTS';
  END IF;

  SELECT COALESCE(MAX(r.priority_rank), 0) INTO caller_max_priority
  FROM public.role_bindings rb
  JOIN public.roles r
    ON r.id = rb.role_id
    AND r.scope_type = rb.scope_type
  WHERE rb.principal_type = v_principal_type
    AND rb.principal_id = v_principal_id
    AND rb.org_id = invite_user_to_org_rbac.org_id
    AND (rb.expires_at IS NULL OR rb.expires_at > now());

  IF caller_max_priority < role_priority THEN
    RETURN 'NO_RIGHTS';
  END IF;

  -- An API key must also hold every permission of the invited role itself, not
  -- only the invite permission and the rank (same traversal and org_member
  -- baseline exemption as assert_request_principal_holds_role_permissions).
  -- Checked under the organization lock, before anything is written.
  IF auth.uid() IS NULL AND api_key_text IS NOT NULL AND EXISTS (
    WITH RECURSIVE target_roles AS (
      SELECT target_role.id AS target_role_id, target_role.scope_type AS target_scope
      FROM public.roles AS target_role
      WHERE target_role.id = role_id

      UNION

      SELECT role_hierarchy.child_role_id, target_roles.target_scope
      FROM target_roles
      INNER JOIN public.role_hierarchy
        ON role_hierarchy.parent_role_id = target_roles.target_role_id
      INNER JOIN public.roles AS child_role
        ON child_role.id = role_hierarchy.child_role_id
        AND child_role.scope_type = target_roles.target_scope
    )
    SELECT 1
    FROM target_roles
    INNER JOIN public.role_permissions
      ON role_permissions.role_id = target_roles.target_role_id
    INNER JOIN public.permissions
      ON permissions.id = role_permissions.permission_id
    WHERE NOT EXISTS (
        SELECT 1
        FROM public.role_permissions AS baseline_permission
        INNER JOIN public.roles AS baseline_role
          ON baseline_role.id = baseline_permission.role_id
        WHERE baseline_role.name = public.rbac_role_org_member()
          AND baseline_permission.permission_id = permissions.id
      )
      AND NOT public.rbac_check_permission_direct(
        permissions.key, auth.uid(), invite_user_to_org_rbac.org_id, NULL, NULL, api_key_text
      )
  ) THEN
    PERFORM public.pg_log(
      'deny: RBAC_INVITE_APIKEY_PERMISSION_NOT_HELD',
      pg_catalog.jsonb_build_object(
        'org_id', invite_user_to_org_rbac.org_id,
        'role_id', role_id
      )
    );
    RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
      USING ERRCODE = '42501';
  END IF;

  SELECT public.users.id INTO invited_user
  FROM public.users
  JOIN auth_cf.users AS au
    ON au.id = public.users.id
  WHERE au.email = invite_user_to_org_rbac.email
    AND au.email_confirmed_at IS NOT NULL
  -- An SSO account may share its email with a password account.
  ORDER BY EXISTS (
      SELECT 1
      FROM auth_cf.identities AS ai
      WHERE ai.user_id = au.id
        AND ai.provider LIKE 'sso:%'
    ) DESC,
    au.created_at,
    au.id
  LIMIT 1;

  IF invited_user IS NOT NULL THEN
    SELECT public.org_users.id INTO current_record
    FROM public.org_users
    WHERE public.org_users.user_id = invited_user.id
      AND public.org_users.org_id = invite_user_to_org_rbac.org_id;

    IF current_record IS NOT NULL THEN
      RETURN 'ALREADY_INVITED';
    ELSIF EXISTS (
      SELECT 1
      FROM public.role_bindings rb
      WHERE rb.principal_type = public.rbac_principal_user()
        AND rb.principal_id = invited_user.id
        AND rb.org_id = invite_user_to_org_rbac.org_id
        AND rb.scope_type = public.rbac_scope_org()
    ) THEN
      -- An org binding already exists (for example a binding-only pending
      -- invitation): adding an org_users invite would not match it.
      RETURN 'ALREADY_INVITED';
    ELSE
      -- Acceptance checks that the recorded sponsor holds every permission of the
      -- invited role, so the invitation is refused up front when it does not.
      IF v_granted_by IS NOT NULL
        AND NOT public.user_holds_org_role_permissions(invite_user_to_org_rbac.org_id, v_granted_by, role_id) THEN
        PERFORM public.pg_log(
          'deny: RBAC_INVITE_SPONSOR_PERMISSION_NOT_HELD',
          pg_catalog.jsonb_build_object(
            'org_id', invite_user_to_org_rbac.org_id,
            'granted_by', v_granted_by,
            'role_id', role_id
          )
        );
        RAISE EXCEPTION 'Cannot assign a role whose permissions exceed your own'
          USING ERRCODE = '42501';
      END IF;

      INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
      VALUES (invited_user.id, invite_user_to_org_rbac.org_id, invite_user_to_org_rbac.role_name, true);

      INSERT INTO public.role_bindings (
        principal_type, principal_id, role_id, scope_type, org_id,
        granted_by, granted_at, expires_at, reason, is_direct
      ) VALUES (
        public.rbac_principal_user(), invited_user.id, role_id, public.rbac_scope_org(), invite_user_to_org_rbac.org_id,
        COALESCE(v_granted_by, invited_user.id), now(), now() - INTERVAL '1 second', 'Pending invitation', true
      ) ON CONFLICT DO NOTHING;

      -- Never report success for an invitation whose binding was not written.
      IF NOT FOUND THEN
        RAISE EXCEPTION 'ALREADY_INVITED';
      END IF;

      RETURN 'OK';
    END IF;
  ELSE
    SELECT * INTO current_tmp_user
    FROM public.tmp_users
    WHERE public.tmp_users.email = invite_user_to_org_rbac.email
      AND public.tmp_users.org_id = invite_user_to_org_rbac.org_id;

    IF current_tmp_user IS NOT NULL THEN
      IF current_tmp_user.cancelled_at IS NOT NULL THEN
        IF current_tmp_user.cancelled_at > (CURRENT_TIMESTAMP - INTERVAL '3 hours') THEN
          RETURN 'TOO_RECENT_INVITATION_CANCELATION';
        ELSE
          RETURN 'NO_EMAIL';
        END IF;
      ELSE
        RETURN 'ALREADY_INVITED';
      END IF;
    ELSE
      RETURN 'NO_EMAIL';
    END IF;
  END IF;
END;
$function$;
