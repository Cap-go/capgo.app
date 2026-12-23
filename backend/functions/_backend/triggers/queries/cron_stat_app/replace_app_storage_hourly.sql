SELECT public.replace_app_storage_hourly(
  p_app_id => :appId::varchar,
  p_owner_org => :ownerOrg::uuid,
  p_cycle_start_day => :cycleStartDay::date,
  p_cycle_end_day => :cycleEndDay::date,
  p_end_exclusive_day => :endExclusiveDay::date,
  p_segment_start => :segmentStart::timestamptz,
  p_rows => :rows::jsonb,
  p_written_at => :writtenAt::timestamptz,
  p_require_current_owner => :requireCurrentOwner::boolean,
  p_app_uuid => :appUuid::nullable(uuid),
  p_calculated_until => :calculatedUntil::timestamptz,
  p_transfer_count => :transferCount::nullable(integer)
)
