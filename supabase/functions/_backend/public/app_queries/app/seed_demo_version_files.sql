INSERT INTO public.version_files (app_version_id, file_ids)
SELECT input.version_id, array_agg(df.id ORDER BY input.ord)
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
INNER JOIN public.delta_files AS df ON df.entry_key = input.entry_key
GROUP BY input.version_id
ON CONFLICT (app_version_id) DO UPDATE SET file_ids = EXCLUDED.file_ids
