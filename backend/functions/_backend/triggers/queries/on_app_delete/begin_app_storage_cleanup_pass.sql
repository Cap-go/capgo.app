SELECT public.begin_app_storage_cleanup_pass(
  :appId::text,
  :ownerOrg::uuid,
  :pass::integer,
  :leaseSeconds::integer,
  :record::jsonb
) AS claim
