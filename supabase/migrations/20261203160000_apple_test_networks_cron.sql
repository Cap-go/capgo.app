-- Daily refresh of the Apple App Review networks that apps with
-- block_provider_infra_requests refuse (triggers/cron_apple_test_networks.ts).
-- The trigger reads the last 7 days of plugin traffic from the capgo.app zone
-- analytics and writes the networks to the PLUGIN_STATE KV the plugin workers
-- read. It does nothing where that zone is not configured (self-hosted,
-- preprod, local), so the rows are harmless there.
--
-- 04:17 UTC enqueues one message; the queue row drains it hourly, so a failed
-- refresh (Cloudflare GraphQL down or over budget) is retried within the hour.

SELECT pgmq.create('cron_apple_test_networks');

INSERT INTO public.cron_tasks (
    name,
    description,
    task_type,
    target,
    hour_interval,
    run_at_hour,
    run_at_minute,
    enabled
)
VALUES
(
    'apple_test_networks',
    'Queue the daily Apple test networks refresh',
    'queue',
    'cron_apple_test_networks',
    NULL,
    4,
    17,
    TRUE
),
(
    'apple_test_networks_queue',
    'Refresh the Apple test networks in PLUGIN_STATE',
    'function_queue',
    '["cron_apple_test_networks"]',
    1,
    NULL,
    18,
    TRUE
)
ON CONFLICT (name) DO NOTHING;
