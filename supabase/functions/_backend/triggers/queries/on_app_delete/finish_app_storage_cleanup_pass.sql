SELECT public.finish_app_storage_cleanup_pass(
  :appId::text,
  :ownerOrg::uuid,
  :pass::integer,
  :done::boolean,
  :requeueDelaySeconds::integer,
  :leaseSeconds::integer
) AS msg_id
