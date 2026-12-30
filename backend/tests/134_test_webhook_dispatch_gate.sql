-- An audit row queues a webhook_dispatcher message only when its org has an enabled webhook.
BEGIN;

SELECT plan(25);

CREATE TEMP TABLE gate_orgs (label text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid());
INSERT INTO gate_orgs (label) VALUES ('none'), ('console'), ('mcp'), ('disabled'), ('late'), ('doomed');

INSERT INTO auth.users (id, email) VALUES ('5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'webhook-gate@example.com');
INSERT INTO public.users (id, email) VALUES ('5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'webhook-gate@example.com')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT id, '5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'Gate ' || label, 'webhook-gate@example.com' FROM gate_orgs;

CREATE FUNCTION pg_temp.org(p_label text) RETURNS uuid LANGUAGE sql SET search_path = '' AS
$$ SELECT id FROM pg_temp.gate_orgs WHERE label = p_label $$;

CREATE FUNCTION pg_temp.queued(p_label text) RETURNS bigint LANGUAGE sql SET search_path = '' AS $$
  SELECT count(*) FROM pgmq.q_webhook_dispatcher
  WHERE message->'payload'->>'org_id' = pg_temp.org(p_label)::text
$$;

CREATE FUNCTION pg_temp.audited(p_label text) RETURNS bigint LANGUAGE sql SET search_path = '' AS $$
  SELECT count(*) FROM public.audit_logs WHERE org_id = pg_temp.org(p_label)
$$;

-- A real customer write: it goes through audit_log_trigger, then on_audit_log_webhook.
CREATE FUNCTION pg_temp.rename_org(p_label text, p_name text) RETURNS void LANGUAGE sql SET search_path = '' AS
$$ UPDATE public.orgs SET name = p_name WHERE id = pg_temp.org(p_label) $$;

CREATE FUNCTION pg_temp.add_webhook(p_label text, p_enabled boolean) RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO public.webhooks (org_id, name, url, enabled, events, created_by)
  VALUES (pg_temp.org(p_label), 'Gate', 'https://example.com/hook', p_enabled, ARRAY['channels'],
    '5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01')
$$;

-- 1. The function keeps the properties that let it read webhooks for any caller.
SELECT ok(
  (SELECT p.prosecdef AND p.proowner = c.relowner AND NOT c.relforcerowsecurity AND p.proconfig = ARRAY['search_path=""']
   FROM pg_catalog.pg_proc p, pg_catalog.pg_class c
   WHERE p.oid = 'public.trigger_webhook_on_audit_log()'::regprocedure AND c.oid = 'public.webhooks'::regclass),
  'The trigger function runs as the webhooks owner, so row-level security cannot hide a webhook'
);
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indrelid = 'public.webhooks'::regclass AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid, 1, true) = 'org_id'
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(enabled = true)'
  ),
  'A partial index on enabled webhooks by org serves the lookup'
);

-- 2. No webhook: audited, not queued.
SELECT cmp_ok(pg_temp.audited('none'), '>', 0::bigint, 'Creating an org without a webhook is audited');
SELECT is(pg_temp.queued('none'), 0::bigint, 'Creating an org without a webhook queues nothing');

-- 3. Enabled console webhook, created in this same transaction. It only subscribes to channels:
-- the event filter stays in the dispatcher, so an orgs event is still queued.
SELECT pg_temp.add_webhook('console', true);
SELECT is(pg_temp.queued('console'), 0::bigint, 'Creating a webhook does not queue an event by itself');
SELECT pg_temp.rename_org('console', 'Gate console 2');
SELECT is(pg_temp.queued('console'), 1::bigint, 'A webhook created earlier in the same transaction receives the event');
SELECT is(
  (SELECT q.message FROM pgmq.q_webhook_dispatcher q WHERE q.message->'payload'->>'org_id' = pg_temp.org('console')::text),
  (SELECT jsonb_build_object(
      'function_name', 'webhook_dispatcher',
      'function_type', 'cloudflare',
      'payload', to_jsonb(a) - 'id' || jsonb_build_object('audit_log_id', a.id))
   FROM public.audit_logs a WHERE a.org_id = pg_temp.org('console') ORDER BY a.id DESC LIMIT 1),
  'The message still carries every column of the audit row'
);

-- 4. Another org's webhook does not count.
SELECT pg_temp.rename_org('none', 'Gate none 2');
SELECT is(pg_temp.queued('none'), 0::bigint, 'Another org''s webhook does not queue this org''s event');

-- 5. MCP subscriptions live in the same table. Unverified and expired ones are the dispatcher's
-- decision (a renewal can land before dispatch), so they are queued too.
INSERT INTO public.webhooks (org_id, name, url, enabled, events, created_by, delivery_version, source, expires_at, mcp_event, mcp_arguments)
VALUES (pg_temp.org('mcp'), 'Gate MCP', 'https://example.com/mcp', true, ARRAY['bundle.uploaded'],
  '5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'standard', 'mcp', now() + interval '1 day', 'bundle.uploaded', '{}'::jsonb);
SELECT pg_temp.rename_org('mcp', 'Gate mcp 2');
SELECT is(pg_temp.queued('mcp'), 1::bigint, 'An unverified MCP subscription queues the event');
UPDATE public.webhooks SET expires_at = now() - interval '1 hour' WHERE org_id = pg_temp.org('mcp');
SELECT pg_temp.rename_org('mcp', 'Gate mcp 3');
SELECT is(pg_temp.queued('mcp'), 2::bigint, 'An expired but enabled MCP subscription still queues the event');

-- 6. Disabled, then enabled, then disabled beside an enabled one, then deleted.
SELECT pg_temp.add_webhook('disabled', false);
SELECT pg_temp.rename_org('disabled', 'Gate disabled 2');
SELECT is(pg_temp.queued('disabled'), 0::bigint, 'A disabled webhook queues nothing');
UPDATE public.webhooks SET enabled = true WHERE org_id = pg_temp.org('disabled');
SELECT pg_temp.rename_org('disabled', 'Gate disabled 3');
SELECT is(pg_temp.queued('disabled'), 1::bigint, 'Enabling the webhook queues the next event');
UPDATE public.webhooks SET enabled = false WHERE org_id = pg_temp.org('disabled');
SELECT pg_temp.add_webhook('disabled', true);
SELECT pg_temp.rename_org('disabled', 'Gate disabled 4');
SELECT is(pg_temp.queued('disabled'), 2::bigint, 'One enabled webhook beside a disabled one is enough');
DELETE FROM public.webhooks WHERE org_id = pg_temp.org('disabled');
SELECT pg_temp.rename_org('disabled', 'Gate disabled 5');
SELECT is(pg_temp.queued('disabled'), 2::bigint, 'Deleting the webhooks stops the queue');

-- 7. The one behaviour change: the check runs at event time, not at dispatch time.
SELECT pg_temp.rename_org('late', 'Gate late 2');
SELECT pg_temp.add_webhook('late', true);
SELECT is(pg_temp.queued('late'), 0::bigint, 'An event that precedes the webhook is not queued for it');
SELECT pg_temp.rename_org('late', 'Gate late 3');
SELECT is(pg_temp.queued('late'), 1::bigint, 'The next event is queued');

-- 8. Bulk write: one message per audit row, for the org with a webhook only.
INSERT INTO public.audit_logs (table_name, record_id, operation, org_id)
SELECT 'channels', n::text, 'UPDATE', o.id
FROM gate_orgs o, pg_catalog.generate_series(1, 500) n WHERE o.label IN ('none', 'late');
SELECT is(pg_temp.queued('none'), 0::bigint, 'A bulk write without a webhook queues nothing');
SELECT is(pg_temp.queued('late'), 501::bigint, 'A bulk write with a webhook queues every row');

-- 9. Callers that cannot read public.webhooks.
CREATE TEMP TABLE gate_app AS SELECT 'com.webhook.gate'::text AS app_id;
INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
SELECT app_id, '', '5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'Gate app', pg_temp.org('console') FROM gate_app;
CREATE TEMP TABLE gate_before AS SELECT pg_temp.queued('console') AS n;
SELECT ok(
  NOT pg_catalog.has_table_privilege('anon', 'public.webhooks', 'SELECT')
  OR (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = 'public.webhooks'::regclass),
  'Client roles cannot freely read webhooks'
);
SELECT set_config('request.jwt.claims', '{"sub":"5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT lives_ok(
  $$ UPDATE public.apps SET name = 'Gate app 2' WHERE app_id = 'com.webhook.gate' $$,
  'A signed-in user''s write still succeeds'
);
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT is(
  (SELECT name::text FROM public.apps WHERE app_id = 'com.webhook.gate'), 'Gate app 2', 'The signed-in user''s write is applied');
SELECT is(
  pg_temp.queued('console') - (SELECT n FROM gate_before), 1::bigint,
  'A signed-in user''s event is queued although row-level security hides webhooks from them'
);
SET LOCAL row_security = off;
SELECT lives_ok($$ SELECT pg_temp.rename_org('console', 'Gate console 3') $$, 'row_security = off does not break the write');
RESET row_security;

-- 10. Org deletion stays silent even though the org has an enabled webhook.
SELECT pg_temp.add_webhook('doomed', true);
INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES ('com.webhook.doomed', '', '5c1d3c0e-7a55-4c1f-9d0b-0b7c2f1e9a01', 'Doomed app', pg_temp.org('doomed'));
SELECT cmp_ok(pg_temp.queued('doomed'), '>', 0::bigint, 'The org to delete has a live webhook');
DELETE FROM pgmq.q_webhook_dispatcher WHERE message->'payload'->>'org_id' = pg_temp.org('doomed')::text;
DELETE FROM public.orgs WHERE id = pg_temp.org('doomed');
SELECT is(pg_temp.queued('doomed'), 0::bigint, 'Deleting the org queues no orphaned event');

SELECT * FROM finish();
ROLLBACK;
