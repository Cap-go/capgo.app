WITH overdue AS (
  SELECT EXTRACT(EPOCH FROM (now() - pending.due_at)) AS overdue_seconds
  FROM public.updates_cache_purge_pending pending
  WHERE pending.due_at <= now()
    AND (pending.lease_token IS NULL OR pending.leased_until <= now())
)
SELECT
  (SELECT count(*) FROM public.updates_cache_purge_pending) AS pending_count,
  (SELECT count(*) FROM overdue WHERE overdue.overdue_seconds > :staleAfterSeconds::numeric) AS stale_count,
  (SELECT max(overdue.overdue_seconds) FROM overdue) AS oldest_overdue_seconds
