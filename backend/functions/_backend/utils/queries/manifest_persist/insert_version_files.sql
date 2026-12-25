INSERT INTO public.version_files (app_version_id, file_ids)
SELECT :versionId::bigint, pg_catalog.array_agg(df.id ORDER BY entry.ord)
FROM pg_catalog.jsonb_array_elements(:rows::jsonb) WITH ORDINALITY AS entry(value, ord)
INNER JOIN public.delta_files AS df
  ON df.entry_key = pg_catalog.sha256(
    pg_catalog.convert_to(
      pg_catalog.json_build_array(
        entry.value->>'s3_path',
        entry.value->>'file_name',
        entry.value->>'file_hash'
      )::text,
      'UTF8'
    )
  )
