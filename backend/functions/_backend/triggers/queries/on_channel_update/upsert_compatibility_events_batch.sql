INSERT INTO public.compatibility_events (
  org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name,
  previous_version_id, previous_version_name, offenders, change_occurred_at
)
SELECT
  :orgId::uuid,
  :appId::text,
  v.source,
  v.platform,
  :channelId::bigint,
  :channelName::text,
  :currentVersionId::bigint,
  :currentVersionName::text,
  v.previous_version_id,
  v.previous_version_name,
  v.offenders::jsonb,
  :changeOccurredAt::timestamptz
FROM unnest(
  :sources::text[],
  :platforms::text[],
  :previousVersionIds::bigint[],
  :previousVersionNames::text[],
  :offendersList::text[]
) AS v(source, platform, previous_version_id, previous_version_name, offenders)
ON CONFLICT (app_id, channel_id, platform, current_version_id, previous_version_id, change_occurred_at) DO UPDATE SET
  org_id = EXCLUDED.org_id,
  source = EXCLUDED.source,
  channel_name = EXCLUDED.channel_name,
  current_version_name = EXCLUDED.current_version_name,
  previous_version_name = EXCLUDED.previous_version_name,
  offenders = EXCLUDED.offenders
