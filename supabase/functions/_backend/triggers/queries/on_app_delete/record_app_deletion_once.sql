SELECT public.record_app_deletion_once(
  :appId::text,
  :ownerOrg::nullable(uuid),
  :createdAt::nullable(timestamptz),
  :transferHistory::jsonb
)
