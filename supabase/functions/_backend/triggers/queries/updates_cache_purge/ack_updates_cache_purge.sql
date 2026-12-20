SELECT public.ack_updates_cache_purge(
  p_lease_token => :leaseToken::uuid,
  p_success => :success::boolean,
  p_retry_after_seconds => :retryAfterSeconds::integer
) AS result
