WITH input AS (
  SELECT :source::text AS source
)
UPDATE public.users
SET onboarding = onboarding
  || jsonb_build_object('ai_agent_connected_at', coalesce(onboarding -> 'ai_agent_connected_at', to_jsonb(now())))
  || CASE WHEN input.source = 'mcp'
    THEN jsonb_build_object('ai_mcp_connected_at', coalesce(onboarding -> 'ai_mcp_connected_at', to_jsonb(now())))
    ELSE '{}'::jsonb
  END
FROM input
WHERE id = :userId::uuid
  AND onboarding ->> 'setup_mode' = 'ai'
  AND (
    onboarding -> 'ai_setup_org_id' IS NULL
    OR EXISTS (
      SELECT 1
      FROM public.role_bindings AS bindings
      WHERE bindings.principal_type = public.rbac_principal_apikey()
        AND bindings.principal_id = :rbacId::nullable(uuid)
        AND bindings.org_id::text = onboarding ->> 'ai_setup_org_id'
    )
  )
  AND (
    onboarding -> 'ai_agent_connected_at' IS NULL
    OR (input.source = 'mcp' AND onboarding -> 'ai_mcp_connected_at' IS NULL)
  )
RETURNING
  coalesce(onboarding -> 'ai_agent_connected_at' = to_jsonb(now()), false) AS agent_first,
  coalesce(onboarding -> 'ai_mcp_connected_at' = to_jsonb(now()), false) AS mcp_first,
  onboarding ->> 'intent' AS intent,
  onboarding ->> 'ai_setup_org_id' AS org_id
