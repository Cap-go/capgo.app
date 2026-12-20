SELECT refresh.calculated_until
FROM public.daily_storage_hourly_refreshes refresh
WHERE refresh.app_id = :appId
  AND refresh.owner_org = :ownerOrg::uuid
  AND refresh.cycle_start = :cycleStartDay::date
  AND refresh.segment_start = :segmentStart::timestamptz
  AND NOT EXISTS (
    SELECT 1
    FROM public.version_meta event
    WHERE event.app_id = refresh.app_id
      AND event.timestamp < pg_catalog.timezone('UTC', :coversUntil::timestamptz)
      AND event.recorded_at > pg_catalog.timezone('UTC', refresh.written_at) - interval '1 hour'
  )
