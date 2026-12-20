INSERT INTO public.audit_logs (
  table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
  actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
) VALUES (
  :tableName,
  :recordId,
  :operation,
  :orgId::uuid,
  :userId::uuid,
  :actorType,
  :actorUserId::uuid,
  :actorApikeyId::nullable(bigint),
  :actorApikeyName::nullable(text),
  :oldRecord::nullable(jsonb),
  :newRecord::nullable(jsonb),
  :changedFields::nullable(text[])
)
