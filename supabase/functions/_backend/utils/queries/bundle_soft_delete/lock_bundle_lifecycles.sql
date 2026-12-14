SELECT public.lock_channel_bundle_lifecycle(id, NULL)
FROM pg_catalog.unnest(:ids::bigint[]) AS t(id)
ORDER BY id
