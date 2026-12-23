WITH input AS (
  SELECT :bindingId::uuid AS binding_id,
         :appId::uuid AS app_id,
         :channelId::uuid AS channel_id,
         :principalType::text AS principal_type,
         :principalId::uuid AS principal_id
)
DELETE FROM public.channel_permission_overrides AS overrides
USING input,
      public.channels AS channels
INNER JOIN public.apps AS apps
  ON apps.app_id = channels.app_id
WHERE overrides.channel_id = channels.id
  AND apps.id = input.app_id
  AND channels.rbac_id = input.channel_id
  AND overrides.principal_type = input.principal_type
  AND overrides.principal_id = input.principal_id
  AND NOT EXISTS (
    SELECT 1
    FROM public.role_bindings AS remaining_bindings
    WHERE remaining_bindings.id <> input.binding_id
      AND remaining_bindings.principal_type = input.principal_type
      AND remaining_bindings.principal_id = input.principal_id
      AND remaining_bindings.app_id = input.app_id
      AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())
      AND (
        remaining_bindings.scope_type = 'app'
        OR (
          remaining_bindings.scope_type = 'channel'
          AND remaining_bindings.channel_id = input.channel_id
        )
      )
  )
