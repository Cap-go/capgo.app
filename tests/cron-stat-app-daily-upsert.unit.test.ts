import type { JsonInput } from 'reylo'
import type { PgClient } from '../backend/functions/_backend/utils/pg.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { upsertDailyMauBatch, upsertDailyVersionBatch } from '../backend/functions/_backend/triggers/queries.generated.ts'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

type Database = Awaited<ReturnType<typeof createMigratedPgliteDatabase>>['database']

const APP_ID = 'com.example.cron-stat-upsert'

describe('cron_stat_app daily_version and daily_mau batch upserts', () => {
  let database: Database
  let pg: PgClient

  beforeAll(async () => {
    ;({ database } = await createMigratedPgliteDatabase())
    pg = mockPgClient(async (sql, params) => {
      const { rows, affectedRows } = await database.query<Record<string, unknown>>(sql, params ? [...params] : [])
      return { rows, rowCount: affectedRows ?? rows.length }
    }) as unknown as PgClient
  })

  afterAll(async () => {
    await database?.close()
  })

  beforeEach(async () => {
    await database.query('DELETE FROM public.daily_version WHERE app_id = $1', [APP_ID])
    await database.query('DELETE FROM public.daily_mau WHERE app_id = $1', [APP_ID])
  })

  async function readTableStats(relname: 'daily_version' | 'daily_mau') {
    await database.query('SELECT pg_catalog.pg_stat_force_next_flush()')
    const { rows: [stats] } = await database.query<{
      n_tup_ins: string
      n_tup_upd: string
    }>(
      `SELECT n_tup_ins::text, n_tup_upd::text
       FROM pg_catalog.pg_stat_user_tables
       WHERE schemaname = 'public' AND relname = $1`,
      [relname],
    )
    return {
      inserts: Number(stats.n_tup_ins),
      updates: Number(stats.n_tup_upd),
    }
  }

  it('upsertDailyVersionBatch skips unchanged rows (0 heap updates) and updates changed/NULL-transitioned rows', async () => {
    expect(upsertDailyVersionBatch.sql).toContain('NOT EXISTS')
    expect(upsertDailyVersionBatch.sql).toContain('IS NOT DISTINCT FROM')
    expect(upsertDailyVersionBatch.sql).toContain('IS DISTINCT FROM')

    const initialBatch = [
      { app_id: APP_ID, date: '2026-12-01', version_name: '1.0.0', get: 100, fail: 2, install: 95, uninstall: 1 },
      { app_id: APP_ID, date: '2026-12-02', version_name: '1.0.0', get: 200, fail: 0, install: 180, uninstall: 3 },
      { app_id: APP_ID, date: '2026-12-03', version_name: '1.1.0', get: null, fail: null, install: null, uninstall: null },
      { app_id: APP_ID, date: '2026-12-04', version_name: '1.1.0', get: 50, fail: 0, install: 40, uninstall: 0 },
    ]

    const beforeInsert = await readTableStats('daily_version')
    await upsertDailyVersionBatch.run(pg, { rows: initialBatch as unknown as JsonInput })
    const afterInsert = await readTableStats('daily_version')

    expect(afterInsert.inserts - beforeInsert.inserts).toBe(4)
    expect(afterInsert.updates - beforeInsert.updates).toBe(0)

    const readRows = async () => {
      const { rows } = await database.query<{
        date: string
        version_name: string
        get: string | null
        fail: string | null
        install: string | null
        uninstall: string | null
        ctid: string
        xmin: string
      }>(
        `SELECT date::text, version_name, get::text, fail::text, install::text, uninstall::text, ctid::text, xmin::text
         FROM public.daily_version
         WHERE app_id = $1
         ORDER BY date, version_name`,
        [APP_ID],
      )
      return rows
    }

    const rowsAfterInsert = await readRows()
    expect(rowsAfterInsert.map(({ date, version_name, get, fail, install, uninstall }) => ({
      date,
      version_name,
      get,
      fail,
      install,
      uninstall,
    }))).toEqual([
      { date: '2026-12-01', version_name: '1.0.0', get: '100', fail: '2', install: '95', uninstall: '1' },
      { date: '2026-12-02', version_name: '1.0.0', get: '200', fail: '0', install: '180', uninstall: '3' },
      { date: '2026-12-03', version_name: '1.1.0', get: null, fail: null, install: null, uninstall: null },
      { date: '2026-12-04', version_name: '1.1.0', get: '50', fail: '0', install: '40', uninstall: '0' },
    ])

    // Re-running the exact same batch (including NULL counters) must write 0 rows and perform 0 updates.
    await upsertDailyVersionBatch.run(pg, { rows: initialBatch as unknown as JsonInput })
    const afterRepeat = await readTableStats('daily_version')
    expect(afterRepeat.inserts - afterInsert.inserts).toBe(0)
    expect(afterRepeat.updates - afterInsert.updates).toBe(0)

    const rowsAfterRepeat = await readRows()
    expect(rowsAfterRepeat).toEqual(rowsAfterInsert)

    // Mixed batch: 1 unchanged, 1 numeric change, 1 NULL -> non-NULL transition, 1 non-NULL -> NULL transition, 1 new row.
    const mixedBatch = [
      { app_id: APP_ID, date: '2026-12-01', version_name: '1.0.0', get: 100, fail: 2, install: 95, uninstall: 1 },
      { app_id: APP_ID, date: '2026-12-02', version_name: '1.0.0', get: 205, fail: 0, install: 180, uninstall: 3 },
      { app_id: APP_ID, date: '2026-12-03', version_name: '1.1.0', get: 0, fail: null, install: null, uninstall: null },
      { app_id: APP_ID, date: '2026-12-04', version_name: '1.1.0', get: 50, fail: null, install: 40, uninstall: 0 },
      { app_id: APP_ID, date: '2026-12-05', version_name: '1.2.0', get: 12, fail: 1, install: 10, uninstall: 0 },
    ]

    await upsertDailyVersionBatch.run(pg, { rows: mixedBatch as unknown as JsonInput })
    const afterMixed = await readTableStats('daily_version')
    expect(afterMixed.inserts - afterRepeat.inserts).toBe(1)
    expect(afterMixed.updates - afterRepeat.updates).toBe(3)

    const rowsAfterMixed = await readRows()
    expect(rowsAfterMixed).toHaveLength(5)
    // Unchanged historical row kept the exact same physical tuple (no rewrite).
    expect(rowsAfterMixed[0].ctid).toBe(rowsAfterInsert[0].ctid)
    expect(rowsAfterMixed[0].xmin).toBe(rowsAfterInsert[0].xmin)
    // Changed rows got updated to new values and moved to new tuple versions.
    expect(rowsAfterMixed[1].get).toBe('205')
    expect(rowsAfterMixed[1].ctid).not.toBe(rowsAfterInsert[1].ctid)
    expect(rowsAfterMixed[2].get).toBe('0')
    expect(rowsAfterMixed[2].ctid).not.toBe(rowsAfterInsert[2].ctid)
    expect(rowsAfterMixed[3].fail).toBeNull()
    expect(rowsAfterMixed[3].ctid).not.toBe(rowsAfterInsert[3].ctid)
    expect(rowsAfterMixed[4]).toMatchObject({
      date: '2026-12-05',
      version_name: '1.2.0',
      get: '12',
      fail: '1',
      install: '10',
      uninstall: '0',
    })
  })

  it('upsertDailyMauBatch skips unchanged rows (0 heap updates, no wasted sequence values) and updates changed rows', async () => {
    expect(upsertDailyMauBatch.sql).toContain('NOT EXISTS')
    expect(upsertDailyMauBatch.sql).toContain('IS NOT DISTINCT FROM')
    expect(upsertDailyMauBatch.sql).toContain('IS DISTINCT FROM')

    const initialBatch = Array.from({ length: 30 }, (_, idx) => ({
      app_id: APP_ID,
      date: `2026-12-${String(idx + 1).padStart(2, '0')}`,
      mau: 1000 + idx,
    }))

    const beforeInsert = await readTableStats('daily_mau')
    await upsertDailyMauBatch.run(pg, { rows: initialBatch as unknown as JsonInput })
    const afterInsert = await readTableStats('daily_mau')

    expect(afterInsert.inserts - beforeInsert.inserts).toBe(30)
    expect(afterInsert.updates - beforeInsert.updates).toBe(0)

    const readRows = async () => {
      const { rows } = await database.query<{
        id: number
        date: string
        mau: string
        ctid: string
        xmin: string
      }>(
        `SELECT id, date::text, mau::text, ctid::text, xmin::text
         FROM public.daily_mau
         WHERE app_id = $1
         ORDER BY date`,
        [APP_ID],
      )
      return rows
    }

    const readSeqLastValue = async () => {
      const { rows: [seq] } = await database.query<{ last_value: string }>(
        'SELECT last_value::text FROM public.daily_mau_id_seq',
      )
      return Number(seq.last_value)
    }

    const rowsAfterInsert = await readRows()
    const seqAfterInsert = await readSeqLastValue()

    // Repeat identical 30-day cycle: 0 inserts, 0 updates, 0 sequence values burned, identical physical tuples.
    await upsertDailyMauBatch.run(pg, { rows: initialBatch as unknown as JsonInput })
    const afterRepeat = await readTableStats('daily_mau')
    const seqAfterRepeat = await readSeqLastValue()

    expect(afterRepeat.inserts - afterInsert.inserts).toBe(0)
    expect(afterRepeat.updates - afterInsert.updates).toBe(0)
    expect(seqAfterRepeat).toBe(seqAfterInsert)
    expect(await readRows()).toEqual(rowsAfterInsert)

    // Mixed batch: 29 unchanged historical days + 1 updated day + 1 new day.
    const mixedBatch = [
      ...initialBatch.slice(0, 29),
      { app_id: APP_ID, date: '2026-12-30', mau: 1500 },
      { app_id: APP_ID, date: '2026-12-31', mau: 42 },
    ]

    await upsertDailyMauBatch.run(pg, { rows: mixedBatch as unknown as JsonInput })
    const afterMixed = await readTableStats('daily_mau')
    const rowsAfterMixed = await readRows()

    expect(afterMixed.inserts - afterRepeat.inserts).toBe(1)
    expect(afterMixed.updates - afterRepeat.updates).toBe(1)
    expect(rowsAfterMixed).toHaveLength(31)

    // All 29 unchanged historical rows kept their exact physical tuples.
    for (let i = 0; i < 29; i++) {
      expect(rowsAfterMixed[i]).toEqual(rowsAfterInsert[i])
    }
    // Day 30 updated in place (same id, new mau, new tuple).
    expect(rowsAfterMixed[29].id).toBe(rowsAfterInsert[29].id)
    expect(rowsAfterMixed[29].mau).toBe('1500')
    expect(rowsAfterMixed[29].ctid).not.toBe(rowsAfterInsert[29].ctid)
    // Day 31 inserted.
    expect(rowsAfterMixed[30]).toMatchObject({ date: '2026-12-31', mau: '42' })
  })
})
