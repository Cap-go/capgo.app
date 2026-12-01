-- Capgo no longer ships Supabase Edge Functions: every handler, including the
-- queue consumer, runs in the Cloudflare API worker.
--
-- Queue wakeups are still built as get_db_url() || '/functions/v1/triggers/...'.
-- Sent through pg_net they would reach the Supabase Edge Functions runtime,
-- which no longer serves anything. Route every target ('*') to
-- http_dispatch_outbox instead: the API worker's QueueDispatcher Durable Object
-- claims the rows every second and sends /functions/v1/triggers/... calls to
-- itself through its API_SELF service binding (/triggers/...).
--
-- Capgo Cloud prod has had this row since 2026-10-27, so nothing changes there.
-- Preprod, alpha, local dev, CI and self-hosted installs move from pg_net to
-- the dispatcher; they all need the API worker now (see
-- docs/migrate-from-supabase-edge-functions.md). pg_net stays installed:
-- deleting this row rolls a database back to it.
INSERT INTO public.http_dispatch_targets (target)
VALUES ('*')
ON CONFLICT (target) DO NOTHING;
