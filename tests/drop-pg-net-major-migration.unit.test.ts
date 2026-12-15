import type { Database } from 'tinbase'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'

// Since Capgo 25 (20261208100000_drop_pg_net_major) every wakeup goes to the outbox:
// no pg_net path, no routing table.
describe('drop_pg_net_major migration', () => {
  let database: Database

  beforeAll(async () => {
    database = (await createMigratedPgliteDatabase()).database
  }, 300_000)

  afterAll(async () => {
    await database?.close?.()
  })

  it('sends a wakeup to the outbox', async () => {
    await database.exec(`TRUNCATE public.http_dispatch_outbox`)
    await database.exec(`
      SELECT public.http_dispatch_post(
        'cron_email',
        'http://localhost/functions/v1/triggers/queue_consumer/sync',
        '{}'::jsonb,
        '{"queue_name":"cron_email"}'::jsonb,
        8000,
        2
      )
    `)
    const { rows } = await database.query<{ target: string, calls: number }>(
      'SELECT target, calls FROM public.http_dispatch_outbox',
    )
    expect(rows).toEqual([{ target: 'cron_email', calls: 2 }])
  })

  it('writes nothing when there are no calls', async () => {
    await database.exec(`TRUNCATE public.http_dispatch_outbox`)
    await database.exec(`SELECT public.http_dispatch_post('cron_email', 'http://localhost/x', '{}', '{}', 8000, 0)`)
    const { rows } = await database.query<{ count: number }>('SELECT count(*)::int AS count FROM public.http_dispatch_outbox')
    expect(rows[0].count).toBe(0)
  })

  it('drops the routing table, the pg_net helpers and their cron task', async () => {
    const { rows: tables } = await database.query<{ name: string | null }>(
      `SELECT to_regclass('public.http_dispatch_targets')::text AS name`,
    )
    expect(tables[0].name).toBeNull()

    const { rows: functions } = await database.query<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname IN ('cleanup_net_http_response', 'delete_http_response')`,
    )
    expect(functions).toEqual([])

    const { rows: cron } = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM public.cron_tasks WHERE name = 'cleanup_net_http_response'`,
    )
    expect(cron[0].count).toBe(0)

    const { rows: extensions } = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_extension WHERE extname = 'pg_net'`,
    )
    expect(extensions[0].count).toBe(0)
  })
})
