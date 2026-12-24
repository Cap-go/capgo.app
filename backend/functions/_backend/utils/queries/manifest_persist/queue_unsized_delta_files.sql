WITH queued AS MATERIALIZED (
  SELECT pgmq.send('on_manifest_create', pg_catalog.jsonb_build_object(
    'function_name', 'on_manifest_create',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'old_record', NULL,
      'record', pg_catalog.to_jsonb(df),
      'type', 'INSERT',
      'table', 'delta_files',
      'schema', 'public'
    )
  )) AS msg_id
  FROM public.delta_files AS df
  WHERE df.file_size = 0
    AND df.id IN (SELECT pg_catalog.unnest(file_ids) FROM public.version_files WHERE app_version_id = :versionId)
)
SELECT count(*)::int AS queued_count FROM queued
