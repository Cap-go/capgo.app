SELECT public.ack_plugin_state_sync_progress(
  p_lease_token => :leaseToken::uuid,
  p_done => :done::text[],
  p_failed => :failed::text[],
  p_deferred => :deferred::text[],
  p_retry_after_seconds => :retryAfterSeconds::integer,
  p_full_done => :fullDone::text[],
  p_removed => :removed::text[],
  p_versions_changed => :versionsChanged::text[],
  p_changed_apps => :changedApps::text[],
  p_continuations => :continuations::jsonb,
  p_app_published => :appPublished::text[],
  p_completed => :completed::jsonb
)
