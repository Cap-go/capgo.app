WITH input AS (
  SELECT
    :userId::uuid AS user_id,
    :keyRbacId::nullable(uuid) AS key_rbac_id
),
target AS (
  SELECT
    id,
    onboarding ->> 'intent' AS intent,
    (
      onboarding ->> 'setup_mode' = 'ai'
      AND (
        nullif(onboarding ->> 'ai_setup_org_id', '') IS NULL
        OR (
          input.key_rbac_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.role_bindings AS bindings
            WHERE bindings.principal_type = public.rbac_principal_apikey()
              AND bindings.principal_id = input.key_rbac_id
              AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'
          )
        )
      )
      AND (
        onboarding -> 'ai_agent_connected_at' IS NULL
        OR onboarding -> 'ai_mcp_connected_at' IS NULL
      )
    ) AS match_ai,
    (
      onboarding ->> 'mobile_path' = 'vibe_coded'
      AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL
      AND (
        nullif(onboarding ->> 'mobile_path_org_id', '') IS NULL
        OR (
          input.key_rbac_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.role_bindings AS bindings
            WHERE bindings.principal_type = public.rbac_principal_apikey()
              AND bindings.principal_id = input.key_rbac_id
              AND bindings.org_id::text = onboarding ->> 'mobile_path_org_id'
          )
        )
      )
      AND (
        nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL
        OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')
      )
    ) AS match_mobile,
    nullif(onboarding ->> 'ai_setup_org_id', '') AS ai_org_id,
    nullif(onboarding ->> 'mobile_path_org_id', '') AS mobile_org_id
  FROM public.users
  CROSS JOIN input
  WHERE id = input.user_id
    AND (
      (
        onboarding ->> 'setup_mode' = 'ai'
        AND (
          onboarding -> 'ai_agent_connected_at' IS NULL
          OR onboarding -> 'ai_mcp_connected_at' IS NULL
        )
      )
      OR (
        onboarding ->> 'mobile_path' = 'vibe_coded'
        AND nullif(onboarding ->> 'mobile_path_completed_at', '') IS NULL
        AND (
          nullif(onboarding ->> 'mobile_mcp_connected_at', '') IS NULL
          OR nullif(onboarding ->> 'mobile_mcp_connected_org_id', '') IS DISTINCT FROM nullif(onboarding ->> 'mobile_path_org_id', '')
        )
      )
    )
  FOR NO KEY UPDATE OF users
)
UPDATE public.users AS u
SET onboarding = u.onboarding
  || CASE WHEN target.match_ai
    THEN jsonb_build_object(
      'ai_agent_connected_at', coalesce(u.onboarding -> 'ai_agent_connected_at', to_jsonb(now())),
      'ai_mcp_connected_at', coalesce(u.onboarding -> 'ai_mcp_connected_at', to_jsonb(now()))
    )
    ELSE '{}'::jsonb
  END
  || CASE WHEN target.match_mobile
    THEN jsonb_build_object(
      'mobile_mcp_connected_at', to_jsonb(now()),
      'mobile_mcp_connected_org_id', to_jsonb(target.mobile_org_id)
    )
    ELSE '{}'::jsonb
  END
FROM target
WHERE u.id = target.id
  AND (target.match_ai OR target.match_mobile)
RETURNING
  (target.match_ai AND coalesce(u.onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false)) AS ai_agent_first,
  (target.match_ai AND coalesce(u.onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false)) AS ai_mcp_first,
  target.match_mobile AS mobile_mcp_first,
  target.intent AS intent,
  target.ai_org_id AS ai_org_id,
  target.mobile_org_id AS mobile_org_id
