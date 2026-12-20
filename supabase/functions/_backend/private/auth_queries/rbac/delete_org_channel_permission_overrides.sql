WITH input AS (
  SELECT :bindingId::uuid AS binding_id,
         :orgId::uuid AS org_id,
         :principalType::text AS principal_type,
         :principalId::uuid AS principal_id
)
DELETE FROM public.channel_permission_overrides AS overrides
USING input,
      public.channels AS channels
INNER JOIN public.apps AS apps
  ON apps.app_id = channels.app_id
WHERE overrides.channel_id = channels.id
  AND apps.owner_org = input.org_id
  AND overrides.principal_type = input.principal_type
  AND overrides.principal_id = input.principal_id
  AND NOT EXISTS (
    SELECT 1
    FROM public.role_bindings AS remaining_bindings
    WHERE remaining_bindings.id <> input.binding_id
      AND remaining_bindings.principal_type = input.principal_type
      AND remaining_bindings.principal_id = input.principal_id
      AND remaining_bindings.org_id = input.org_id
      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())
  )
