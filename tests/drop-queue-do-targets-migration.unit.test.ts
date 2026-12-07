import type { HttpDispatchRow } from '../supabase/functions/_backend/utils/http_dispatch.ts'
import { createPgliteEngine, Database } from 'tinbase'
import { loadSupabaseProject } from 'tinbase/node'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HTTP_DISPATCH_CLAIM_SQL } from '../supabase/functions/_backend/utils/http_dispatch.ts'

// 20261207092419_drop_queue_do_targets: every queue runs on its Queue Durable
// Object, so the per-queue switch is gone and the claim no longer reads it.
const WAKEUP_URL = 'http://localhost/functions/v1/triggers/queue_consumer/sync'

describe('drop queue_do_targets migration', () => {
  let database: Database

  beforeAll(async () => {
    const project = await loadSupabaseProject(process.cwd())
    database = await Database.create(await createPgliteEngine())
    await database.runMigrations(project.migrations)
  }, 300_000)

  afterAll(async () => {
    await database?.close?.()
  })

  it('removes the table', async () => {
    const { rows } = await database.query<{ exists: boolean }>(`SELECT pg_catalog.to_regclass('public.queue_do_targets') IS NOT NULL AS exists`)
    expect(rows).toEqual([{ exists: false }])
  })

  it('still lets the dispatcher claim queue wakeups', async () => {
    await database.query(`
      INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
      VALUES ('cron_email', $1, pg_catalog.jsonb_build_object('queue_name', 'cron_email', 'batch_size', 100), 8000, 2)
    `, [WAKEUP_URL])

    const { rows } = await database.query<HttpDispatchRow>(HTTP_DISPATCH_CLAIM_SQL, [100])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ target: 'cron_email', body: { queue_name: 'cron_email', batch_size: 100 }, timeout_ms: 8000, calls: 2 })
    expect(rows[0]).not.toHaveProperty('queue_do')
    // The claim still deletes what it returns.
    expect((await database.query(HTTP_DISPATCH_CLAIM_SQL, [100])).rows).toEqual([])
  })
})
