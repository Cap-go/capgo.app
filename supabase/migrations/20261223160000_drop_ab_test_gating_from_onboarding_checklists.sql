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
