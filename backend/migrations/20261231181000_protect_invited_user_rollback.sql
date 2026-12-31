-- Protect invited user adoption while rollbackCreatedUser removes a failed invite account.
-- The rollback writes a tombstone keyed by user_id with a lease_token, deletes public.users and
-- commits. Adoption paths serialize on the same per-user advisory transaction lock and refuse to
-- recreate public.users or accept the invitation while the tombstone is fresh.
-- The rollback then deletes the GoTrue account here, in one transaction with the tombstone and
-- under a lock on the GoTrue user row. A dashboard login needs that row too, so it commits either
-- before the delete, which then keeps the account, or after it, and is refused.
-- No deletion can be outstanding once the tombstone is gone, so a stale tombstone (> 5 minutes,
-- the rollback died) is dropped and the account is adopted. Nobody else may delete it.

CREATE TABLE public.invited_user_rollbacks (
    user_id uuid PRIMARY KEY,
    lease_token uuid DEFAULT pg_catalog.gen_random_uuid() NOT NULL,
    last_sign_in_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT pg_catalog.now() NOT NULL
);

COMMENT ON TABLE public.invited_user_rollbacks IS 'Tombstones written by accept_invitation rollbackCreatedUser. Blocks invite adoption until the lease owner deleted the GoTrue account or found it in use again, or until the row is stale. last_sign_in_at is the GoTrue value when the rollback started: a different value means someone logged in since.';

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

CREATE OR REPLACE FUNCTION public.lock_invited_user_rollback(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    -- The rollback died before it deleted the account. Dropping its tombstone also takes its
    -- lease away, so it can no longer delete the account if it resumes.
    DELETE FROM public.invited_user_rollbacks
    WHERE invited_user_rollbacks.user_id = p_user_id
        AND invited_user_rollbacks.created_at < pg_catalog.now() - interval '5 minutes';

    IF EXISTS (
        SELECT 1
        FROM public.invited_user_rollbacks
        WHERE invited_user_rollbacks.user_id = p_user_id
    ) THEN
        RETURN 'PENDING';
    END IF;

    RETURN 'NONE';
END;
$$;

REVOKE ALL ON FUNCTION public.lock_invited_user_rollback(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_invited_user_rollback(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_invited_user_rollback_pending(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_lease_token uuid;
    v_last_sign_in_at timestamp with time zone;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    SELECT users.last_sign_in_at
    INTO v_last_sign_in_at
    FROM auth_cf.users
    WHERE users.id = p_user_id;

    INSERT INTO public.invited_user_rollbacks (user_id, lease_token, last_sign_in_at, created_at)
    VALUES (p_user_id, pg_catalog.gen_random_uuid(), v_last_sign_in_at, pg_catalog.now())
    ON CONFLICT (user_id) DO UPDATE
    SET lease_token = pg_catalog.gen_random_uuid(),
        last_sign_in_at = EXCLUDED.last_sign_in_at,
        created_at = pg_catalog.now()
    RETURNING invited_user_rollbacks.lease_token
    INTO v_lease_token;

    RETURN v_lease_token::text;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_invited_user_rollback_pending(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_invited_user_rollback_pending(uuid) TO service_role;

-- Ends the rollback: DELETED, ADOPTED (someone uses the account, so it is kept) or EXPIRED
-- (the caller lost its lease, so it must not touch the account).
CREATE OR REPLACE FUNCTION public.delete_rolled_back_invited_user(
    p_user_id uuid,
    p_lease_token uuid
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    SET row_security TO 'off'
    AS $$
DECLARE
    v_rollback public.invited_user_rollbacks%ROWTYPE;
    v_last_sign_in_at timestamp with time zone;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('invited_user_rollback:' || p_user_id::text, 0)
    );

    DELETE FROM public.invited_user_rollbacks
    WHERE invited_user_rollbacks.user_id = p_user_id
        AND invited_user_rollbacks.lease_token = p_lease_token
    RETURNING invited_user_rollbacks.*
    INTO v_rollback;

    IF v_rollback.user_id IS NULL THEN
        RETURN 'EXPIRED';
    END IF;

    -- A GoTrue login updates this row, and the public.users foreign key locks it on insert.
    -- Both wait for this transaction, or this waits for them.
    SELECT users.last_sign_in_at
    INTO v_last_sign_in_at
    FROM auth_cf.users
    WHERE users.id = p_user_id
    FOR UPDATE;

    -- Separate statement after the lock, so it sees a login that committed while this waited.
    IF v_last_sign_in_at IS DISTINCT FROM v_rollback.last_sign_in_at OR EXISTS (
        SELECT 1
        FROM public.users
        WHERE users.id = p_user_id
    ) THEN
        RETURN 'ADOPTED';
    END IF;

    DELETE FROM auth_cf.users
    WHERE users.id = p_user_id;

    RETURN 'DELETED';
END;
$$;

REVOKE ALL ON FUNCTION public.delete_rolled_back_invited_user(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_rolled_back_invited_user(uuid, uuid) TO service_role;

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
