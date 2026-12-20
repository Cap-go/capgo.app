INSERT INTO public.delta_files AS df (app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
SELECT DISTINCT ON (input.entry_key)
  input.app_id, input.s3_path, input.file_name, input.file_hash, input.file_size, input.path_key, input.entry_key
FROM (
  SELECT
    app_versions.id AS version_id,
    app_versions.app_id,
    entry.ord,
    data.file_name,
    data.s3_path,
    data.file_hash,
    COALESCE(data.file_size, 0) AS file_size,
    public.delta_path_key(data.s3_path) AS path_key,
    public.delta_entry_key(data.s3_path, data.file_name, data.file_hash) AS entry_key
  FROM jsonb_array_elements(:manifestRows::jsonb) WITH ORDINALITY AS entry(value, ord)
  CROSS JOIN LATERAL jsonb_to_record(entry.value) AS data(
    version_name text,
    file_name text,
    s3_path text,
    file_hash text,
    file_size bigint
  )
  INNER JOIN public.app_versions
    ON app_versions.app_id = :appId::text
    AND app_versions.name = data.version_name
) AS input
ORDER BY input.entry_key, input.file_size DESC
ON CONFLICT (entry_key) DO UPDATE SET file_size = EXCLUDED.file_size
WHERE df.file_size = 0 AND EXCLUDED.file_size > 0
