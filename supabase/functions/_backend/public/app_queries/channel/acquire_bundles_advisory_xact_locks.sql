SELECT pg_catalog.pg_advisory_xact_lock(version_id)
FROM unnest(:versionIds::bigint[]) AS version_id
ORDER BY version_id
