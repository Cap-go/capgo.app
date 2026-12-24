SELECT
  pg_is_in_recovery() AS in_recovery,
  (
    SELECT EXTRACT(EPOCH FROM (now() - marker.committed_at))
    FROM public.read_replica_commit_marker marker
    WHERE marker.id = 1
  ) AS marker_age_seconds,
  CASE
    WHEN pg_is_in_recovery() THEN EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))
  END AS replay_age_seconds
