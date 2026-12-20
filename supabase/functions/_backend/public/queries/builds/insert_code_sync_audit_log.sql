WITH input AS (
  SELECT :userId::uuid AS user_id
)
INSERT INTO public.audit_logs (
  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id, old_record, new_record
)
SELECT
  'app_code_sync',
  :appId,
  :operation,
  :orgId,
  input.user_id,
  'user',
  input.user_id,
  :oldRecord::nullable(jsonb),
  :newRecord::nullable(jsonb)
FROM input
