SELECT refresh.calculated_until
FROM public.daily_storage_hourly_refreshes refresh
CROSS JOIN LATERAL (
  SELECT pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour' AS recorded_after
) cutoff
WHERE refresh.app_id = :appId
  AND refresh.owner_org = :ownerOrg::uuid
  AND refresh.cycle_start = :cycleStartDay::date
  AND refresh.segment_start = :segmentStart::timestamptz
  AND NOT EXISTS (
    WITH candidates AS NOT MATERIALIZED (
      SELECT event.timestamp, event.recorded_at
      FROM public.version_meta event
      WHERE event.app_id = refresh.app_id
        AND event.timestamp < pg_catalog.timezone('UTC', :coversUntil::timestamptz)
        AND event.recorded_at > cutoff.recorded_after
    )
    -- Probe the event-time index first. Any candidate at or before this
    -- lower bound was recorded more than an hour late and is in the
    -- partial index. Overlap is harmless because we only check existence.
    SELECT 1 FROM candidates
    WHERE "timestamp" > cutoff.recorded_after - interval '1 hour'
    UNION ALL
    SELECT 1 FROM candidates
    WHERE "timestamp" < recorded_at - interval '1 hour'
  )
