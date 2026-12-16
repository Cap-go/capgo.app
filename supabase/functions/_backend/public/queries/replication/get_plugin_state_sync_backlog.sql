WITH waiting AS (
  -- source_commit_at is set on the first claim and kept across retries and
  -- deferrals, so it measures how long a change has waited. due_at cannot:
  -- every deferral moves it 1.1 s ahead. Cursor pages of a running full sync
  -- (kind full, non-empty ref) inherit the first page's barrier and are skipped.
  SELECT EXTRACT(EPOCH FROM (now() - COALESCE(pending.source_commit_at, pending.due_at))) AS age_seconds
  FROM public.plugin_state_sync_pending pending
  WHERE NOT (pending.kind = 'full' AND pending.ref <> '')
)
SELECT
  (SELECT count(*) FROM public.plugin_state_sync_pending) AS pending_count,
  (SELECT count(*) FROM waiting WHERE waiting.age_seconds > :staleAfterSeconds::numeric) AS stale_count,
  (SELECT max(waiting.age_seconds) FROM waiting) AS oldest_age_seconds,
  (SELECT count(*) FROM public.plugin_state_sync_failed) AS failed_count
