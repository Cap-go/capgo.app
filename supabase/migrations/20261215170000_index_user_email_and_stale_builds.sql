-- Exact email lookups can return multiple profiles. Keep that behavior.
CREATE INDEX IF NOT EXISTS idx_users_email ON public.users (email);

-- Match listStaleBuildRequests and TERMINAL_BUILD_STATUSES in utils/build_timeout.ts.
-- Index only unfinished builds so the oldest-first poll skips historical builds.
CREATE INDEX IF NOT EXISTS idx_build_requests_nonterminal_updated_at
  ON public.build_requests (updated_at)
  WHERE status <> ALL (ARRAY['succeeded', 'failed', 'expired', 'released', 'cancelled']::varchar[]);
