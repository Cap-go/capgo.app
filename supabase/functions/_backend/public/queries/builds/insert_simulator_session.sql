INSERT INTO public.simulator_sessions (
  owner_org, app_id, platform, name, status, requested_by, max_duration_minutes
)
VALUES (:orgId, :appId, :platform, :name::nullable(text), 'starting', :userId, 40)
RETURNING id
