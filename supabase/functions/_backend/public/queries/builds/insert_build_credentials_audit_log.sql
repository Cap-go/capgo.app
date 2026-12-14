WITH input AS (
  SELECT :userId::uuid AS user_id
)
INSERT INTO public.audit_logs (
  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
)
SELECT
  'app_build_credentials',
  :recordId,
  :operation,
  :orgId,
  input.user_id,
  :actorType,
  input.user_id,
  :actorApikeyId::nullable(int8),
  :actorApikeyName::nullable(text),
  :oldRecord::nullable(jsonb),
  :newRecord::nullable(jsonb),
  :changedFields::nullable(text[])
FROM input
