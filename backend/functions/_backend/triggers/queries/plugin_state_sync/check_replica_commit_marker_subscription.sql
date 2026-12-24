SELECT committed_at >= :requiredCommitAt::timestamptz AND (pg_catalog.pg_is_in_recovery() OR EXISTS (
  SELECT 1 FROM pg_catalog.pg_subscription_rel marker_rel
  WHERE marker_rel.srrelid = 'public.read_replica_commit_marker'::regclass AND marker_rel.srsubstate = 'r'
    AND (SELECT count(*) FROM pg_catalog.pg_subscription_rel source_rel
      JOIN pg_catalog.pg_class source_table ON source_table.oid = source_rel.srrelid
      JOIN pg_catalog.pg_namespace source_schema ON source_schema.oid = source_table.relnamespace
      WHERE source_rel.srsubid = marker_rel.srsubid AND source_rel.srsubstate = 'r'
        AND source_schema.nspname = 'public'
        AND source_table.relname = ANY (ARRAY['apps', 'orgs', 'stripe_info', 'channels', 'channel_devices',
          'app_versions', 'version_files', 'delta_files', 'delta_sessions', 'read_replica_commit_marker']::text[])) = 10
)) AS ready
FROM public.read_replica_commit_marker
WHERE id = 1
