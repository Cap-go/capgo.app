import { createPgliteEngine, Database } from 'tinbase'
import { loadSupabaseProject } from 'tinbase/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 20261130151526_restore_pg_net recreates http_dispatch_targets after
// 20261125134644_drop_pg_net. It routes '*' to the outbox only where a
// QueueDispatcher is already draining it (Capgo Cloud), so prod stays on the
// dispatcher while fresh and self-hosted installs get pg_net back.
const RESTORE_VERSION = '20261130151526'

describe('restore_pg_net migration', () => {
  let database: Database
  let restore: { name: string, sql: string }

  // Re-applies the migration (it is idempotent) and returns the routed targets.
  async function applyRestore(): Promise<string[]> {
    await database.query('DELETE FROM supabase_migrations.schema_migrations WHERE version = $1', [RESTORE_VERSION])
    await database.runMigrations([restore])
    const { rows } = await database.query<{ target: string }>('SELECT target FROM public.http_dispatch_targets ORDER BY target')
    return rows.map(row => row.target)
  }

  // The state 20261125134644_drop_pg_net leaves: no routing table, and an outbox
  // that was never written to.
  async function resetOutbox(): Promise<void> {
    await database.exec(`
      DROP TABLE IF EXISTS public.http_dispatch_targets;
      TRUNCATE public.http_dispatch_outbox;
      ALTER TABLE public.http_dispatch_outbox ALTER COLUMN id RESTART;
    `)
  }

  beforeAll(async () => {
    const project = await loadSupabaseProject(process.cwd())
    const found = project.migrations.find(migration => migration.name.startsWith(RESTORE_VERSION))
    if (!found)
      throw new Error(`migration ${RESTORE_VERSION} not found`)
    restore = found
    database = await Database.create(await createPgliteEngine())
    await database.runMigrations(project.migrations.filter(migration => migration.name < restore.name))
  }, 300_000)

  afterAll(async () => {
    await database?.close?.()
  })

  it('keeps pg_net for a fresh install whose outbox was never used', async () => {
    await resetOutbox()
    expect(await applyRestore()).toEqual([])
  })

  it('keeps a database on the QueueDispatcher when its outbox is being drained', async () => {
    await resetOutbox()
    // Wakeups that were written and already claimed (claims delete the rows),
    // plus one just written and not claimed yet.
    await database.exec(`
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      SELECT 'cron_email', 'http://localhost/functions/v1/triggers/queue_consumer/sync', '{}', 8000, 1
      FROM generate_series(1, 150);
      DELETE FROM public.http_dispatch_outbox;
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      VALUES ('cron_email', 'http://localhost/functions/v1/triggers/queue_consumer/sync', '{}', 8000, 1);
    `)
    expect(await applyRestore()).toEqual(['*'])
  })

  it('keeps pg_net when recent wakeups were never claimed (drop and restore in one update)', async () => {
    await resetOutbox()
    await database.exec(`
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      SELECT 'cron_email', 'http://localhost/functions/v1/triggers/queue_consumer/sync', '{}', 8000, 1
      FROM generate_series(1, 150);
    `)
    expect(await applyRestore()).toEqual([])
  })

  it('moves a database whose dispatcher stopped draining back to pg_net', async () => {
    await resetOutbox()
    // Claimed once, but a wakeup has now waited 10 minutes.
    await database.exec(`
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      SELECT 'cron_email', 'http://localhost/functions/v1/triggers/queue_consumer/sync', '{}', 8000, 1
      FROM generate_series(1, 150);
      DELETE FROM public.http_dispatch_outbox;
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls, created_at)
      VALUES ('cron_email', 'http://localhost/functions/v1/triggers/queue_consumer/sync', '{}', 8000, 1,
              pg_catalog.clock_timestamp() - INTERVAL '10 minutes');
    `)
    expect(await applyRestore()).toEqual([])
  })

  it('restores the pg_net helpers and their cron task', async () => {
    const { rows } = await database.query<{ fn: string | null }>(`
      SELECT to_regprocedure(name)::text AS fn
      FROM (VALUES ('public.cleanup_net_http_response()'), ('public.delete_http_response(bigint)')) AS f(name)
    `)
    expect(rows.map(row => row.fn)).toEqual(['cleanup_net_http_response()', 'delete_http_response(bigint)'])
    const cron = await database.query(`SELECT 1 FROM public.cron_tasks WHERE name = 'cleanup_net_http_response' AND enabled`)
    expect(cron.rows).toHaveLength(1)
  })

  it('keeps the restored functions and routing table away from API roles', async () => {
    const { rows } = await database.query<{ exposed: boolean }>(`
      SELECT bool_or(has_function_privilege(r.role, f.fn, 'EXECUTE')) OR bool_or(has_table_privilege(r.role, 'public.http_dispatch_targets', 'SELECT')) AS exposed
      FROM (VALUES ('anon'), ('authenticated')) AS r(role)
      CROSS JOIN (VALUES
        ('public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer)'),
        ('public.cleanup_net_http_response()'),
        ('public.delete_http_response(bigint)')
      ) AS f(fn)
    `)
    expect(rows[0]?.exposed).toBe(false)
  })
})
