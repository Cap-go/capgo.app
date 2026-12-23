-- Protect invited user adoption until GoTrue deletion completes in rollbackCreatedUser.
-- When rollbackCreatedUser claims ownership of a failed invite account, it writes a
-- tombstone row keyed by user_id before deleting public.users and committing. Concurrent
-- adoption paths serialize on the same per-user advisory transaction lock and refuse to
-- recreate public.users or accept the invitation while a tombstone exists. Once GoTrue
-- deleteUser finishes (or confirms 404), clear_invited_user_rollback removes the row.

CREATE TABLE public.invited_user_rollbacks (
    user_id uuid PRIMARY KEY,
    created_at timestamp with time zone DEFAULT pg_catalog.now() NOT NULL
);

COMMENT ON TABLE public.invited_user_rollbacks IS 'Pending GoTrue deletion tombstones written by accept_invitation rollbackCreatedUser. Blocks concurrent invite adoption until GoTrue deleteUser finishes and clear_invited_user_rollback removes the row.';

ALTER TABLE public.invited_user_rollbacks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Deny direct access to invited_user_rollbacks"
ON public.invited_user_rollbacks
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

REVOKE ALL ON TABLE public.invited_user_rollbacks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.invited_user_rollbacks TO service_role;

CREATE OR REPLACE FUNCTION public.lock_invited_user_rollback(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_created_at timestamp with time zone;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    SELECT invited_user_rollbacks.created_at
    INTO v_created_at
    FROM public.invited_user_rollbacks
    WHERE invited_user_rollbacks.user_id = p_user_id;

    IF v_created_at IS NULL THEN
        RETURN 'NONE';
    END IF;

    IF v_created_at < pg_catalog.now() - interval '60 seconds' THEN
        RETURN 'STALE';
    END IF;

    RETURN 'PENDING';
END;
$$;

REVOKE ALL ON FUNCTION public.lock_invited_user_rollback(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_invited_user_rollback(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_invited_user_rollback_pending(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    INSERT INTO public.invited_user_rollbacks (user_id)
    VALUES (p_user_id)
    ON CONFLICT (user_id) DO UPDATE
    SET created_at = pg_catalog.now();

    RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.mark_invited_user_rollback_pending(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_invited_user_rollback_pending(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.clear_invited_user_rollback(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    DELETE FROM public.invited_user_rollbacks
    WHERE invited_user_rollbacks.user_id = p_user_id;

    RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.clear_invited_user_rollback(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_invited_user_rollback(uuid) TO service_role;

-- Serialize acceptance with invite rollbacks and reject adoption while GoTrue deletion is pending.
CREATE OR REPLACE FUNCTION public.accept_tmp_user_invitation(p_invite_magic_string text, p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_org_id uuid;
    v_invite public.tmp_users%ROWTYPE;
    v_role_id uuid;
    v_rbac_role_name text;
    v_inviter_id uuid;
BEGIN
    SELECT tmp_users.org_id
    INTO v_org_id
    FROM public.tmp_users
    WHERE tmp_users.invite_magic_string = p_invite_magic_string
        AND tmp_users.cancelled_at IS NULL
    LIMIT 1;

    IF v_org_id IS NULL THEN
        RETURN 'NO_INVITE';
    END IF;

    PERFORM public.lock_rbac_orgs(v_org_id);

    IF public.lock_invited_user_rollback(p_user_id) <> 'NONE' THEN
        RETURN 'USER_ROLLBACK_IN_PROGRESS';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.users
        WHERE public.users.id = p_user_id
    ) THEN
        RETURN 'NO_USER';
    END IF;

    PERFORM 1
    FROM public.users
    WHERE public.users.id = p_user_id
    FOR UPDATE;

    SELECT tmp_users.*
    INTO v_invite
    FROM public.tmp_users
    WHERE tmp_users.invite_magic_string = p_invite_magic_string
        AND tmp_users.cancelled_at IS NULL
    LIMIT 1
    FOR UPDATE;

    IF v_invite.id IS NULL THEN
        RETURN 'NO_INVITE';
    END IF;

    v_rbac_role_name := pg_catalog.btrim(v_invite.rbac_role_name);
    IF v_rbac_role_name IS NULL OR v_rbac_role_name = '' THEN
        RETURN 'ROLE_NOT_FOUND';
    END IF;

    v_inviter_id := v_invite.invited_by_user_id;
    IF v_inviter_id IS NULL THEN
        RETURN 'INVITER_NOT_FOUND';
    END IF;

    PERFORM public.assert_principal_can_grant_org_role(
        v_invite.org_id,
        v_inviter_id,
        v_rbac_role_name,
        'accept_tmp_user_invitation'
    );

    SELECT roles.id
    INTO v_role_id
    FROM public.roles
    WHERE roles.name = v_rbac_role_name
        AND roles.scope_type = public.rbac_scope_org()
        AND roles.is_assignable = true
    LIMIT 1;

    IF v_role_id IS NULL THEN
        RETURN 'ROLE_NOT_FOUND';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS FALSE
    ) THEN
        RETURN 'ALREADY_MEMBER';
    END IF;

    DELETE FROM public.role_bindings
    WHERE role_bindings.principal_type = public.rbac_principal_user()
        AND role_bindings.principal_id = p_user_id
        AND role_bindings.scope_type = public.rbac_scope_org()
        AND role_bindings.org_id = v_invite.org_id;

    INSERT INTO public.role_bindings (
        principal_type,
        principal_id,
        role_id,
        scope_type,
        org_id,
        granted_by,
        granted_at,
        reason,
        is_direct
    ) VALUES (
        public.rbac_principal_user(),
        p_user_id,
        v_role_id,
        public.rbac_scope_org(),
        v_invite.org_id,
        v_inviter_id,
        pg_catalog.now(),
        'Accepted invitation',
        true
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
    ) THEN
        INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
        VALUES (p_user_id, v_invite.org_id, v_rbac_role_name, false);
    ELSE
        UPDATE public.org_users
        SET is_invite = false,
            rbac_role_name = v_rbac_role_name,
            updated_at = pg_catalog.now()
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS TRUE;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = p_user_id
            AND org_users.org_id = v_invite.org_id
            AND org_users.app_id IS NULL
            AND org_users.channel_id IS NULL
            AND org_users.is_invite IS FALSE
    ) THEN
        RAISE EXCEPTION 'MEMBERSHIP_NOT_FINALIZED';
    END IF;

    DELETE FROM public.tmp_users
    WHERE tmp_users.id = v_invite.id;

    RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.accept_tmp_user_invitation(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_tmp_user_invitation(text, uuid) TO service_role;
