import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DOC_FEEDBACK_QUOTA_UPSERT_SQL } from '../supabase/functions/_backend/utils/doc_agent_feedback.ts'

// Runs the worker's own quota upsert against Postgres, on the quota table from the migration.
const MIGRATION = new URL('../supabase/migrations/20261221170000_agent_doc_feedback.sql', import.meta.url)
const QUOTA_TABLE = /CREATE TABLE "public"\."agent_doc_feedback_quota"[\s\S]*?\n\);/

describe('doc feedback Postgres quota upsert', () => {
  let db: PGlite

  beforeAll(async () => {
    const table = readFileSync(MIGRATION, 'utf8').match(QUOTA_TABLE)
    expect(table).not.toBeNull()
    db = new PGlite()
    await db.exec(table![0])
  })

  afterAll(async () => {
    await db?.close()
  })

  async function consume(identityKey: string, ttlSeconds: number) {
    const { rows } = await db.query<{ request_count: number }>(DOC_FEEDBACK_QUOTA_UPSERT_SQL, [identityKey, ttlSeconds])
    return Number(rows[0].request_count)
  }

  async function windowStart(identityKey: string) {
    const { rows } = await db.query<{ window_started_at: Date }>(
      'SELECT window_started_at FROM public.agent_doc_feedback_quota WHERE identity_key = $1',
      [identityKey],
    )
    return rows[0].window_started_at.getTime()
  }

  it('restarts an expired window at 1, then counts inside the new window', async () => {
    await db.query(
      `INSERT INTO public.agent_doc_feedback_quota (identity_key, window_started_at, request_count)
       VALUES ('ip:expired', now() - interval '2 hours', 30)`,
    )
    const expiredStart = await windowStart('ip:expired')

    expect(await consume('ip:expired', 3600)).toBe(1)
    const resetStart = await windowStart('ip:expired')
    expect(resetStart).toBeGreaterThan(expiredStart)

    expect(await consume('ip:expired', 3600)).toBe(2)
    expect(await windowStart('ip:expired')).toBe(resetStart)
  })

  it('starts a new identity at 1 and keeps counting inside an open window', async () => {
    expect(await consume('apikey:1', 3600)).toBe(1)
    expect(await consume('apikey:1', 3600)).toBe(2)
    expect(await consume('apikey:1', 3600)).toBe(3)
  })
})
