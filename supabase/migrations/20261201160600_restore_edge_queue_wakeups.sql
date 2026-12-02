-- Undo 20261201025633_route_queue_wakeups_to_api_worker where nothing drains
-- the outbox.
--
-- Capgo.app#4290 dropped Supabase Edge Functions and routed every queue wakeup
-- ('*') to http_dispatch_outbox, so every install needed the API worker's
-- QueueDispatcher. That change is reverted: Edge Functions are back, and fresh,
-- local, CI and self-hosted installs wake their consumers through pg_net again,
-- as they did before.
--
-- The applied migration stays in place (migrations are append-only), so this
-- one removes its '*' row unless a dispatcher has claimed outbox rows (claims
-- delete them, so the identity is at least 100 ahead of the rows still there).
-- Capgo Cloud has routed '*' to its dispatcher since 2026-10-27 and keeps it:
-- prod does not change. A fresh install, or a self-host that applied the
-- previous migration without running the API worker, only has unclaimed rows
-- and moves back to pg_net. Unlike 20261130151526_restore_pg_net there is no
-- "nothing waited 5 minutes" check: a dispatcher that is briefly behind during
-- a deploy must not move prod off it.
--
-- Rows already in the outbox are left as they are; consumers run again on the
-- next cron tick. To force a database either way, insert or delete the '*' row
-- in public.http_dispatch_targets.
DO $$
DECLARE
  outbox_ids bigint;
BEGIN
  EXECUTE pg_catalog.format(
    'SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM %s',
    pg_catalog.pg_get_serial_sequence('public.http_dispatch_outbox', 'id')
  )
  INTO outbox_ids;

  IF outbox_ids - (SELECT count(*) FROM public.http_dispatch_outbox) < 100 THEN
    DELETE FROM public.http_dispatch_targets WHERE target = '*';
  END IF;
END;
$$;
