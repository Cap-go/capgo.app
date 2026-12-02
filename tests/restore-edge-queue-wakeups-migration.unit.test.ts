import { createPgliteEngine, Database } from 'tinbase'
import { loadSupabaseProject } from 'tinbase/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 20261201160600_restore_edge_queue_wakeups undoes the '*' route that
// 20261201025633_route_queue_wakeups_to_api_worker added, except where a
// QueueDispatcher already drains the outbox (Capgo Cloud).
const RESTORE_VERSION = '20261201160600'
const WAKEUP_URL = 'http://localhost/functions/v1/triggers/queue_consumer/sync'

describe('restore_edge_queue_wakeups migration', () => {
  let database: Database
  let restore: { name: string, sql: string }

  // Re-applies the migration and returns the routed targets.
  async function applyRestore(): Promise<string[]> {
    await database.query('DELETE FROM supabase_migrations.schema_migrations WHERE version = $1', [RESTORE_VERSION])
    await database.runMigrations([restore])
    const { rows } = await database.query<{ target: string }>('SELECT target FROM public.http_dispatch_targets ORDER BY target')
    return rows.map(row => row.target)
  }

  // The state 20261201025633 leaves: '*' routed, and an outbox never written to.
  async function resetOutbox(): Promise<void> {
    await database.exec(`
      INSERT INTO public.http_dispatch_targets (target) VALUES ('*') ON CONFLICT (target) DO NOTHING;
      TRUNCATE public.http_dispatch_outbox;
      ALTER TABLE public.http_dispatch_outbox ALTER COLUMN id RESTART;
    `)
  }

  async function writeWakeups(count: number): Promise<void> {
    await database.query(`
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      SELECT 'cron_email', $1, '{}', 8000, 1 FROM generate_series(1, $2::int)
    `, [WAKEUP_URL, count])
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

  it('moves a fresh install back to pg_net', async () => {
    await resetOutbox()
    expect(await applyRestore()).toEqual([])
  })

  it('moves a database whose wakeups were never claimed back to pg_net', async () => {
    await resetOutbox()
    await writeWakeups(150)
    expect(await applyRestore()).toEqual([])
  })

  it('keeps a database on the QueueDispatcher when its outbox is being drained', async () => {
    await resetOutbox()
    // Claimed wakeups (claims delete the rows), plus one not claimed yet.
    await writeWakeups(150)
    await database.exec('DELETE FROM public.http_dispatch_outbox')
    await writeWakeups(1)
    expect(await applyRestore()).toEqual(['*'])
  })

  it('keeps a draining database on the QueueDispatcher even when a wakeup is late', async () => {
    await resetOutbox()
    await writeWakeups(150)
    await database.exec(`
      DELETE FROM public.http_dispatch_outbox;
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls, created_at)
      VALUES ('cron_email', '${WAKEUP_URL}', '{}', 8000, 1, pg_catalog.clock_timestamp() - INTERVAL '10 minutes');
    `)
    expect(await applyRestore()).toEqual(['*'])
  })

  it('leaves per-queue targets alone', async () => {
    await resetOutbox()
    await database.exec(`INSERT INTO public.http_dispatch_targets (target) VALUES ('cron_email')`)
    expect(await applyRestore()).toEqual(['cron_email'])
    await database.exec(`DELETE FROM public.http_dispatch_targets WHERE target = 'cron_email'`)
  })
})
