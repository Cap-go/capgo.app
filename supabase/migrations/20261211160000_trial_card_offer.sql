-- Paid-ads signups (both current offer=trial_card and legacy offer=direct)
-- start with a zero-length trial (trial_at = NOW()) until a payment card is saved.
CREATE OR REPLACE FUNCTION "public"."generate_org_user_stripe_info_on_org_create"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  solo_plan_stripe_id varchar;
  pending_customer_id varchar;
  trial_at_date timestamptz;
  org_super_admin_role_id uuid;
BEGIN
  PERFORM set_config('capgo.org_creation_bootstrap_org_id', NEW.id::text, true);

  INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
  VALUES (NEW.created_by, NEW.id, public.rbac_role_org_super_admin(), false);

  SELECT id INTO org_super_admin_role_id
  FROM public.roles
  WHERE name = public.rbac_role_org_super_admin()
    AND scope_type = public.rbac_scope_org()
  LIMIT 1;

  IF org_super_admin_role_id IS NOT NULL THEN
    INSERT INTO public.role_bindings (
      principal_type, principal_id, role_id, scope_type, org_id,
      granted_by, granted_at, reason, is_direct
    ) VALUES (
      public.rbac_principal_user(), NEW.created_by, org_super_admin_role_id, public.rbac_scope_org(), NEW.id,
      NEW.created_by, now(), 'Organization creator', true
    ) ON CONFLICT DO NOTHING;
  END IF;

  IF NEW.customer_id IS NOT NULL THEN
    PERFORM set_config('capgo.org_creation_bootstrap_org_id', '', true);
    RETURN NEW;
  END IF;

  pending_customer_id := 'pending_' || NEW.id::text;

  IF EXISTS (
    SELECT 1
    FROM public.stripe_info
    WHERE customer_id = pending_customer_id
  ) THEN
    UPDATE public.orgs
    SET customer_id = pending_customer_id
    WHERE id = NEW.id;

    PERFORM set_config('capgo.org_creation_bootstrap_org_id', '', true);
    RETURN NEW;
  END IF;

  SELECT stripe_id INTO solo_plan_stripe_id
  FROM public.plans
  WHERE name = 'Solo'
  LIMIT 1;

  IF solo_plan_stripe_id IS NULL THEN
    PERFORM set_config('capgo.org_creation_bootstrap_org_id', '', true);
    RAISE WARNING 'Solo plan not found, skipping sync stripe_info creation for org %', NEW.id;
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM auth_cf.users
    WHERE id = NEW.created_by
      AND raw_app_meta_data ->> 'offer' IN ('direct', 'trial_card')
  ) THEN
    -- Paid-ads offer (trial_card or legacy direct): zero-length trial until a card starts the 14-day trial.
    trial_at_date := NOW();
  ELSE
    trial_at_date := NOW() + INTERVAL '15 days';
  END IF;

  INSERT INTO public.stripe_info (
    customer_id,
    product_id,
    trial_at,
    status,
    is_good_plan
  ) VALUES (
    pending_customer_id,
    solo_plan_stripe_id,
    trial_at_date,
    NULL,
    true
  );

  UPDATE public.orgs
  SET customer_id = pending_customer_id
  WHERE id = NEW.id;

  PERFORM set_config('capgo.org_creation_bootstrap_org_id', '', true);

  RETURN NEW;
END;
$$;
