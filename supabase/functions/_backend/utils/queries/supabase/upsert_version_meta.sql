SELECT public.upsert_version_meta(
  p_app_id => :appId::varchar,
  p_version_id => :versionId::bigint,
  p_size => :size::bigint,
  p_timestamp => :timestamp::nullable(timestamptz)
) AS result
