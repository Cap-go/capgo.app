SELECT committed_at >= :requiredCommitAt::timestamptz AS ready
FROM public.read_replica_commit_marker
WHERE id = 1
