INSERT INTO public.channel_auto_pause_attempts (channel_id, failed_at)
SELECT failed.id, :failedAt::timestamptz
FROM pg_catalog.unnest(:channelIds::bigint[]) AS failed(id)
ON CONFLICT (channel_id) DO UPDATE SET failed_at = EXCLUDED.failed_at
