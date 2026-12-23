-- Remove legacy A/B test predicates from onboarding checklist assignment functions.
-- Both builder_todo_list_v4 (100% A since 2026-10-17) and
-- todo_list_v4_double_intent (100% A since 2026-10-20) are promoted unconditionally.
-- public.protect_users_ab_test_state() is intentionally kept because it also
-- guards users.created_at and users.created_via_invite against client tampering.

CREATE OR REPLACE FUNCTION "public"."assign_app_onboarding_todo_list_version"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_creator uuid := auth.uid();
  v_setup jsonb;
BEGIN
  IF v_creator IS NULL AND (NEW.onboarding ->> 'created_by_user_id')
    ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    v_creator := (NEW.onboarding ->> 'created_by_user_id')::uuid;
  END IF;
  v_setup := CASE WHEN pg_catalog.jsonb_typeof(NEW.onboarding -> 'setup') = 'object'
    THEN NEW.onboarding -> 'setup' ELSE '{}'::jsonb END;
  IF v_creator IS NOT NULL THEN
    NEW.onboarding := COALESCE(NEW.onboarding, '{}'::jsonb)
      || pg_catalog.jsonb_build_object('created_by_user_id', v_creator::text);
    -- Serialize app creation with assignment reconciliation. If assignment wins
    -- the user lock first, this insert sees it; otherwise reconciliation sees
    -- the committed app. A single users PK lookup bounds this insert-time lock.
    PERFORM 1 FROM public.users AS u WHERE u.id = v_creator FOR SHARE;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.users AS u
    JOIN public.orgs AS o ON o.id = NEW.owner_org
    WHERE u.id = v_creator AND o.created_by = u.id
      AND u.created_via_invite IS FALSE
      AND u.onboarding ->> 'intent' IN ('both', 'exploring')
      AND o.onboarding ->> 'intent' IN ('both', 'exploring')
  ) THEN
    NEW.onboarding := public.add_double_intent_onboarding_paths(NEW.onboarding);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.orgs AS o
    WHERE o.id = NEW.owner_org
      AND o.onboarding ->> 'intent' = 'ota'
  ) AND EXISTS (
    SELECT 1 FROM public.users AS u
    JOIN public.orgs AS o ON o.id = NEW.owner_org
    WHERE u.id = v_creator AND o.created_by = u.id
      AND u.onboarding ->> 'intent' = 'builder'
  ) THEN
    NEW.onboarding := pg_catalog.jsonb_set(COALESCE(NEW.onboarding, '{}'::jsonb), '{setup}',
      (v_setup - 'ota_todo_list_version' - 'selected_builder_platform')
        || public.new_builder_onboarding_setup_v1(), true);
  ELSE
    NEW.onboarding := pg_catalog.jsonb_set(COALESCE(NEW.onboarding, '{}'::jsonb), '{setup}',
      v_setup || pg_catalog.jsonb_build_object(
        'todo_list_version', 4,
        'ota_todo_list_version', '1',
        'paths', pg_catalog.jsonb_build_array('ota'),
        'selected_path', 'ota',
        'steps', pg_catalog.jsonb_build_object('ota', public.new_ota_onboarding_steps_v1())
      ), true);
  END IF;
  RETURN NEW;
END;
$_$;

CREATE OR REPLACE FUNCTION "public"."reconcile_double_intent_app_onboarding"("p_user_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_changed integer;
BEGIN
  SELECT u.* INTO v_user FROM public.users AS u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND OR v_user.created_via_invite IS DISTINCT FROM false
    OR COALESCE(v_user.onboarding ->> 'intent', '') NOT IN ('both', 'exploring')
  THEN
    RETURN 0;
  END IF;
  UPDATE public.apps AS a
  SET onboarding = public.add_double_intent_onboarding_paths(a.onboarding)
  FROM public.orgs AS o
  WHERE o.created_by = p_user_id AND a.owner_org = o.id
    AND o.onboarding ->> 'intent' IN ('both', 'exploring')
    AND a.onboarding ->> 'created_by_user_id' = p_user_id::text
    AND a.need_onboarding IS TRUE
    AND NOT a.onboarding ? 'getting_started_dismissed_at'
    AND COALESCE(a.onboarding #>> '{setup,outcome}', '') NOT IN ('completed', 'skipped')
    AND a.onboarding IS DISTINCT FROM public.add_double_intent_onboarding_paths(a.onboarding);
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  RETURN v_changed;
END;
$$;

-- Automatically upgrade pre-existing unfinished apps when a self-signup user
-- later selects a double intent (both / exploring). Uses the same users -> apps
-- lock order as assign_app_onboarding_todo_list_version and reconcile_double_intent_app_onboarding.
CREATE OR REPLACE FUNCTION "public"."reconcile_double_intent_on_user_update"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  PERFORM public.reconcile_double_intent_app_onboarding(NEW.id);
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."reconcile_double_intent_on_user_update"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."reconcile_double_intent_on_user_update"() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS "reconcile_double_intent_on_user_update" ON "public"."users";
CREATE TRIGGER "reconcile_double_intent_on_user_update"
  AFTER UPDATE OF "onboarding" ON "public"."users"
  FOR EACH ROW
  WHEN (
    NEW.created_via_invite IS FALSE
    AND COALESCE(NEW.onboarding ->> 'intent', '') IN ('both', 'exploring')
    AND COALESCE(OLD.onboarding ->> 'intent', '') IS DISTINCT FROM COALESCE(NEW.onboarding ->> 'intent', '')
  )
  EXECUTE FUNCTION "public"."reconcile_double_intent_on_user_update"();

-- Synchronously reconcile an eligible unfinished app when onboarding resumes
-- (e.g., if org intent became eligible after app creation). Reads orgs/users
-- via MVCC SELECT while holding the apps FOR UPDATE lock to avoid lock-order inversion.
CREATE OR REPLACE FUNCTION "public"."verify_getting_started"("p_app_id" character varying) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_owner_org uuid;
  v_onboarding jsonb;
BEGIN
  IF p_app_id IS NULL OR btrim(p_app_id) = '' THEN
    RAISE EXCEPTION 'APP_NOT_FOUND';
  END IF;

  SELECT apps.owner_org
  INTO v_owner_org
  FROM public.apps
  WHERE apps.app_id = p_app_id
  FOR UPDATE;

  IF v_owner_org IS NULL THEN
    RAISE EXCEPTION 'NO_PERMISSION';
  END IF;

  IF NOT public.rbac_check_permission_request(
    public.rbac_perm_app_read(),
    v_owner_org,
    p_app_id,
    NULL::bigint
  ) THEN
    RAISE EXCEPTION 'NO_PERMISSION';
  END IF;

  v_onboarding := public.refresh_one_app_onboarding_progress(p_app_id);

  -- Completing pending onboarding fires cleanup_onboarding_app_data_on_complete.
  -- Keep that write behind app.update_settings so app readers cannot wipe demo data.
  IF public.rbac_check_permission_request(
    public.rbac_perm_app_update_settings(),
    v_owner_org,
    p_app_id,
    NULL::bigint
  ) THEN
    UPDATE public.apps AS a
    SET onboarding = public.add_double_intent_onboarding_paths(a.onboarding)
    FROM public.orgs AS o
    JOIN public.users AS u ON u.id = o.created_by
    WHERE a.app_id = p_app_id
      AND a.owner_org = o.id
      AND u.created_via_invite IS FALSE
      AND u.onboarding ->> 'intent' IN ('both', 'exploring')
      AND o.onboarding ->> 'intent' IN ('both', 'exploring')
      AND a.onboarding ->> 'created_by_user_id' = u.id::text
      AND a.need_onboarding IS TRUE
      AND NOT a.onboarding ? 'getting_started_dismissed_at'
      AND COALESCE(a.onboarding #>> '{setup,outcome}', '') NOT IN ('completed', 'skipped')
      AND a.onboarding IS DISTINCT FROM public.add_double_intent_onboarding_paths(a.onboarding);

    IF public.app_has_real_bundle(p_app_id)
      AND NOT public.has_seeded_demo_data(p_app_id)
    THEN
      PERFORM public.try_complete_pending_onboarding(p_app_id);
    END IF;
  END IF;

  SELECT apps.onboarding
  INTO v_onboarding
  FROM public.apps
  WHERE apps.app_id = p_app_id;

  RETURN v_onboarding;
END;
$$;

-- One-time idempotent backfill for already-eligible unfinished apps.
UPDATE public.apps AS a
SET onboarding = public.add_double_intent_onboarding_paths(a.onboarding)
FROM public.orgs AS o
JOIN public.users AS u ON u.id = o.created_by
WHERE a.owner_org = o.id
  AND u.created_via_invite IS FALSE
  AND u.onboarding ->> 'intent' IN ('both', 'exploring')
  AND o.onboarding ->> 'intent' IN ('both', 'exploring')
  AND a.onboarding ->> 'created_by_user_id' = u.id::text
  AND a.need_onboarding IS TRUE
  AND NOT a.onboarding ? 'getting_started_dismissed_at'
  AND COALESCE(a.onboarding #>> '{setup,outcome}', '') NOT IN ('completed', 'skipped')
  AND a.onboarding IS DISTINCT FROM public.add_double_intent_onboarding_paths(a.onboarding);

CREATE INDEX IF NOT EXISTS idx_users_lower_trim_email
  ON public.users (lower(btrim(email)))
  WHERE email IS NOT NULL;

-- Dedicated service-role-only lease table for Bento Aha email tag sync.
-- Deliberately omits a foreign key to public.users so discovered aliases
-- remain recoverable on retry even if the source user is deleted mid-flight.
CREATE SEQUENCE IF NOT EXISTS "public"."user_aha_email_sync_leases_revision_seq"
  AS bigint
  START WITH 1
  INCREMENT BY 1
  MINVALUE 1
  NO MAXVALUE
  CACHE 1;

ALTER SEQUENCE "public"."user_aha_email_sync_leases_revision_seq" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."user_aha_email_sync_leases" (
  "lease_key" text NOT NULL,
  "user_id" uuid NOT NULL,
  "aliases" text[] NOT NULL DEFAULT '{}'::text[],
  "expires_at" timestamp with time zone NOT NULL,
  "sweep_token" text,
  "last_backoff_token" text,
  "sweep_attempts" integer NOT NULL DEFAULT 0,
  "revision" bigint NOT NULL DEFAULT nextval('public.user_aha_email_sync_leases_revision_seq'::regclass),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "user_aha_email_sync_leases_pkey" PRIMARY KEY ("lease_key"),
  CONSTRAINT "user_aha_email_sync_leases_sweep_attempts_nonnegative" CHECK ("sweep_attempts" >= 0),
  CONSTRAINT "user_aha_email_sync_leases_revision_positive" CHECK ("revision" >= 1)
);

ALTER TABLE "public"."user_aha_email_sync_leases" OWNER TO "postgres";

ALTER SEQUENCE "public"."user_aha_email_sync_leases_revision_seq"
  OWNED BY "public"."user_aha_email_sync_leases"."revision";
REVOKE ALL ON SEQUENCE "public"."user_aha_email_sync_leases_revision_seq" FROM PUBLIC;
REVOKE ALL ON SEQUENCE "public"."user_aha_email_sync_leases_revision_seq" FROM "anon";
REVOKE ALL ON SEQUENCE "public"."user_aha_email_sync_leases_revision_seq" FROM "authenticated";
GRANT ALL ON SEQUENCE "public"."user_aha_email_sync_leases_revision_seq" TO "service_role";

COMMENT ON TABLE "public"."user_aha_email_sync_leases" IS 'Short-lived per-message Bento Aha email tag sync leases. Service role only; survives user deletion so retries still reconcile discovered aliases.';

CREATE INDEX IF NOT EXISTS "idx_user_aha_email_sync_leases_user_id"
  ON "public"."user_aha_email_sync_leases" ("user_id", "expires_at");

CREATE INDEX IF NOT EXISTS "idx_user_aha_email_sync_leases_expires_at"
  ON "public"."user_aha_email_sync_leases" ("expires_at", "lease_key");

CREATE UNIQUE INDEX IF NOT EXISTS "idx_user_aha_email_sync_leases_last_backoff_token"
  ON "public"."user_aha_email_sync_leases" ("last_backoff_token")
  WHERE "last_backoff_token" IS NOT NULL;

ALTER TABLE "public"."user_aha_email_sync_leases" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."user_aha_email_sync_leases" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."user_aha_email_sync_leases" FROM "anon";
REVOKE ALL ON TABLE "public"."user_aha_email_sync_leases" FROM "authenticated";
GRANT ALL ON TABLE "public"."user_aha_email_sync_leases" TO "service_role";

DROP POLICY IF EXISTS "Deny all direct access" ON "public"."user_aha_email_sync_leases";
CREATE POLICY "Deny all direct access"
ON "public"."user_aha_email_sync_leases"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
