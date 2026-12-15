INSERT INTO public.version_files (app_version_id, file_ids)
SELECT :versionId::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)
FROM pg_catalog.jsonb_array_elements(:rows::jsonb) WITH ORDINALITY AS entry(value, ord)
INNER JOIN public.delta_files AS df
  ON df.entry_key = public.delta_entry_key(entry.value->>'s3_path', entry.value->>'file_name', entry.value->>'file_hash')
