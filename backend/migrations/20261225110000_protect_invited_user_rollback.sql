-- Protect invited user adoption until GoTrue deletion completes in rollbackCreatedUser.
-- When rollbackCreatedUser claims ownership of a failed invite account, it writes a
-- tombstone row keyed by user_id with an exclusive lease_token before deleting public.users
-- and committing. Concurrent adoption paths serialize on the same per-user advisory
-- transaction lock and refuse to recreate public.users or accept the invitation while a
-- tombstone exists. Stale tombstones (> 5 minutes) can be claimed exclusively by at most one
-- caller at a time via atomic lease rotation. Cleaners verify lease ownership before calling
-- GoTrue deleteUser and only clear the tombstone if their lease_token still matches.
-- A dashboard login can recreate public.users after the rollback removed it. The account is
-- then in use again: cleaners drop the tombstone instead of deleting it, and a stale
-- tombstone no longer blocks the invitation.

CREATE TABLE public.invited_user_rollbacks (
    user_id uuid PRIMARY KEY,
    lease_token uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT pg_catalog.now() NOT NULL
);

COMMENT ON TABLE public.invited_user_rollbacks IS 'Pending GoTrue deletion tombstones written by accept_invitation rollbackCreatedUser. Blocks concurrent invite adoption until the lease owner completes GoTrue deleteUser and clears the row, or until the row is stale and public.users exists again.';

ALTER TABLE public.invited_user_rollbacks ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Deny direct access to invited_user_rollbacks"
ON public.invited_user_rollbacks
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

REVOKE ALL ON TABLE public.invited_user_rollbacks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.invited_user_rollbacks TO service_role;

CREATE OR REPLACE FUNCTION public.lock_invited_user_rollback(
    p_user_id uuid,
    p_claim_stale boolean DEFAULT false
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_created_at timestamp with time zone;
    v_lease_token uuid;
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

    -- The cleanup never finished and the account is in use again, so the rollback is over.
    IF v_created_at < pg_catalog.now() - interval '5 minutes' AND EXISTS (
        SELECT 1
        FROM public.users
        WHERE users.id = p_user_id
    ) THEN
        DELETE FROM public.invited_user_rollbacks
        WHERE invited_user_rollbacks.user_id = p_user_id;

        RETURN 'NONE';
    END IF;

    IF p_claim_stale AND v_created_at < pg_catalog.now() - interval '5 minutes' THEN
        UPDATE public.invited_user_rollbacks
        SET created_at = pg_catalog.now(),
            lease_token = pg_catalog.gen_random_uuid()
        WHERE invited_user_rollbacks.user_id = p_user_id
            AND invited_user_rollbacks.created_at < pg_catalog.now() - interval '5 minutes'
        RETURNING invited_user_rollbacks.lease_token
        INTO v_lease_token;

        IF v_lease_token IS NOT NULL THEN
            RETURN 'CLAIMED:' || v_lease_token::text;
        END IF;
    END IF;

    RETURN 'PENDING';
END;
$$;

REVOKE ALL ON FUNCTION public.lock_invited_user_rollback(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_invited_user_rollback(uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_invited_user_rollback_pending(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_lease_token uuid;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    INSERT INTO public.invited_user_rollbacks (user_id, lease_token, created_at)
    VALUES (p_user_id, pg_catalog.gen_random_uuid(), pg_catalog.now())
    ON CONFLICT (user_id) DO UPDATE
    SET lease_token = pg_catalog.gen_random_uuid(),
        created_at = pg_catalog.now()
    RETURNING invited_user_rollbacks.lease_token
    INTO v_lease_token;

    RETURN v_lease_token::text;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_invited_user_rollback_pending(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_invited_user_rollback_pending(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.check_invited_user_rollback_lease(
    p_user_id uuid,
    p_lease_token uuid
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.invited_user_rollbacks
        WHERE invited_user_rollbacks.user_id = p_user_id
            AND invited_user_rollbacks.lease_token = p_lease_token
            AND invited_user_rollbacks.created_at >= pg_catalog.now() - interval '5 minutes'
    ) THEN
        RETURN 'EXPIRED';
    END IF;

    -- The rollback removed public.users before this check. If the row is back, someone
    -- signed in and uses the account: keep it and end the rollback.
    IF EXISTS (
        SELECT 1
        FROM public.users
        WHERE users.id = p_user_id
    ) THEN
        DELETE FROM public.invited_user_rollbacks
        WHERE invited_user_rollbacks.user_id = p_user_id;

        RETURN 'ADOPTED';
    END IF;

    RETURN 'ACTIVE';
END;
$$;

REVOKE ALL ON FUNCTION public.check_invited_user_rollback_lease(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_invited_user_rollback_lease(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.clear_invited_user_rollback(
    p_user_id uuid,
    p_lease_token uuid
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    DELETE FROM public.invited_user_rollbacks
    WHERE invited_user_rollbacks.user_id = p_user_id
        AND invited_user_rollbacks.lease_token = p_lease_token;

    RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.clear_invited_user_rollback(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_invited_user_rollback(uuid, uuid) TO service_role;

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

    IF public.lock_invited_user_rollback(p_user_id, false) <> 'NONE' THEN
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
