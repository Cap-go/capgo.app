INSERT INTO public.ai_release_usage_daily (day, org_id, app_id, requests, changelog_requests)
VALUES (:day::date, :orgId::uuid, :appId, 1, :changelogRequests::int)
ON CONFLICT (day, org_id, app_id) DO UPDATE SET
  requests = public.ai_release_usage_daily.requests + 1,
  changelog_requests = public.ai_release_usage_daily.changelog_requests + EXCLUDED.changelog_requests
