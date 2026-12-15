import type { Client } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { describe, expect, it, vi } from 'vitest'
import { configureRepairSession, recoverBundle, repairPage, storageEndpoint } from '../scripts/repair_bundle_sizes.ts'

const bundle = {
  id: 1,
  app_id: 'com.example.test',
  name: 'v1',
  owner_org: 'demo',
  r2_path: 'orgs/demo/apps/com.example.test/v1.zip',
  created_at: '2025-01-31T12:00:00.654Z',
  size: 0,
  event_size: null,
  uploaded: null,
}

describe('historical bundle size repair', () => {
  it('honors local storage settings and preserves explicit schemes', () => {
    expect(storageEndpoint({ S3_ENDPOINT: 'localhost:9000', S3_SSL: 'false' }))
      .toEqual({ endPoint: 'http://localhost:9000', region: 'us-east-1' })
    expect(storageEndpoint({ S3_ENDPOINT: 'https://store.example', S3_SSL: 'false', S3_REGION: 'auto' }))
      .toEqual({ endPoint: 'https://store.example', region: 'auto' })
    expect(storageEndpoint({ S3_ENDPOINT: 'store.example' }).endPoint).toBe('https://store.example')
  })

  it('uses an existing open lifetime without creating another charge', async () => {
    const head = vi.fn()
    const uploaded = '2025-01-31T12:00:01Z'
    expect(await recoverBundle({ ...bundle, event_size: 100, uploaded }, head))
      .toEqual({ size: 100, uploaded, addEvent: false })
    expect(head).not.toHaveBeenCalled()
  })

  it('uses the size and second-resolution time from the same object HEAD', async () => {
    const uploaded = '2025-01-31T12:00:00.000Z'
    const head = vi.fn().mockResolvedValue({ size: 200, lastModified: new Date(uploaded) })
    expect(await recoverBundle(bundle, head)).toEqual({ size: 200, uploaded, addEvent: true })
    expect(head).toHaveBeenCalledWith(bundle.r2_path)
  })

  it.each([
    [{ created_at: null }, 'invalid-upload-time'],
    [{ created_at: 'invalid' }, 'invalid-upload-time'],
    [{ event_size: -100 }, 'closed-lifetime'],
    [{ r2_path: 'orgs/other/apps/com.example.test/v1.zip' }, 'ambiguous-key'],
    [{ size: 400 }, 'size-mismatch'],
  ])('refuses ambiguous evidence %j', async (changes, reason) => {
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T12:00:01Z') })
    await expect(recoverBundle({ ...bundle, ...changes }, head)).rejects.toThrow(reason)
  })

  it('rejects a stale object and unavailable storage without guessing the upload date', async () => {
    await expect(recoverBundle(bundle, async () => ({ size: 200, lastModified: new Date(0) }))).rejects.toThrow('invalid-upload-time')
    await expect(recoverBundle(bundle, vi.fn().mockRejectedValue(new Error('unavailable')))).rejects.toThrow('head-failed')
  })
})

describe('historical repair transactions', () => {
  const live = { ...bundle, storage_provider: 'r2', deleted: false, deleted_at: null }
  it.each([false, true])('advances past either deletion marker without inspecting storage or adding charges (apply=%s)', async (apply) => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [
      { ...live, deleted: true },
      { ...live, id: 2, deleted_at: '2025-02-01T00:00:00Z' },
    ] })
    const head = vi.fn()
    const result = await repairPage({ query } as unknown as Client, live.app_id, 0, 2, apply, head)
    expect(result).toMatchObject({ cursor: 2, scanned: 2, repairs: 0, events: 0 })
    expect(head).not.toHaveBeenCalled()
    expect(query.mock.calls.slice(1).map(([sql]) => sql)).toEqual([apply ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN READ ONLY', 'COMMIT'])
  })

  it('reports conflicting positive sizes without attempting a repair', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ ...live, size: 101, event_size: 100, uploaded: live.created_at }] })
    const result = await repairPage({ query } as unknown as Client, live.app_id, 0, 1, true, vi.fn())
    expect(result.failures).toEqual([{ id: 1, reason: 'size-mismatch' }])
    expect(result.repairs).toBe(0)
    expect(query.mock.calls.slice(1).map(([sql]) => sql)).toEqual(['BEGIN ISOLATION LEVEL REPEATABLE READ', 'COMMIT'])
  })

  it.each([false, true])('rejects missing coverage or overlapping legacy usage before writes (apply=%s)', async (apply) => {
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T18:00:00Z') })
    for (const [rows, reason] of [
      [[], 'no-refresh-cutoff'],
      [[{ calculated_until: '2025-01-31T17:00:00Z' }], 'no-refresh-cutoff'],
      [[{ calculated_until: '2025-02-01T00:00:00Z', overlaps_legacy: true }], 'ambiguous-legacy-segment'],
    ] as const) {
      const query = vi.fn()
        .mockResolvedValueOnce({ rows: [live] })
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows })
      await expect(repairPage({ query } as unknown as Client, live.app_id, 0, 1, apply, head, true)).rejects.toThrow(reason)
      expect(query).toHaveBeenLastCalledWith('ROLLBACK')
      expect(query).toHaveBeenCalledTimes(4)
    }
  })

  it.each([false, true])('requires a saved boundary even when later activity reproduces the same totals (apply=%s)', async (apply) => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [live] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{
        owner_org: live.owner_org,
        segment: '-infinity',
        cycle_start: '2025-01-31',
        starts: '2025-01-31T09:00:00Z',
        previous_cutoff: null,
        ends: '2025-02-28T09:00:00Z',
        calculated_until: '2025-02-01T00:00:00Z',
      }] })
      .mockResolvedValue({ rows: [{ date: '2025-01-31', storage_byte_hours: 900 }] })
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T12:00:00Z') })
    await expect(repairPage({ query } as unknown as Client, live.app_id, 0, 1, apply, head, true))
      .rejects.toThrow('ambiguous-cycle-boundary')
    expect(query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(query).toHaveBeenCalledTimes(4)
  })

  it('refuses event writes while a refresh can still publish its old ledger snapshot', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [live] })
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T18:00:00Z') })
    await expect(repairPage({ query } as unknown as Client, live.app_id, 0, 1, true, head))
      .rejects.toThrow('pause-and-drain-storage-refreshes')
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('audits older metadata but only replaces cycles affected by new uploads', async () => {
    const older = { ...live, id: 2, event_size: 100, uploaded: '2024-12-01T12:00:00Z' }
    const old = { owner_org: live.owner_org, segment: '-infinity', cycle_start: '2024-12-01', starts: '2024-12-01T00:00:00Z', ends: '2025-01-01T00:00:00Z', calculated_until: '2025-01-01T00:00:00Z' }
    const current = { ...old, cycle_start: '2025-01-01', starts: old.ends, ends: '2025-02-01T00:00:00Z', calculated_until: '2025-02-01T00:00:00Z' }
    const query = vi.fn(async (sql: string, args: string[]) => {
      if (sql.includes('WITH page'))
        return { rows: [live, older] }
      if (sql.includes('billing_cycle_for_anchor'))
        return { rows: args[1].startsWith('2024') ? [old, current] : [current] }
      return { rows: [], rowCount: 2 }
    })
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T18:00:00Z') })
    await repairPage({ query } as unknown as Client, live.app_id, 0, 2, true, head, true)
    const replacements = query.mock.calls.filter(([sql]) => sql.includes('replace_app_storage_hourly'))
    expect(replacements.map(([, args]) => args[2])).toEqual([current.cycle_start])
    expect(query.mock.calls.some(([sql, args]) => sql.includes('SELECT date, storage_byte_hours') && args[2] === old.cycle_start)).toBe(true)
  })

  it('rolls back before inserting a missing event if an intraday anchor shift changes stored totals', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [live] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{
        owner_org: live.owner_org,
        segment: '-infinity',
        cycle_start: '2025-01-31',
        starts: '2025-01-31T09:00:00Z',
        previous_cutoff: '2025-01-31T09:00:00Z',
        ends: '2025-02-28T09:00:00Z',
        calculated_until: '2025-02-01T00:00:00Z',
      }] })
      .mockResolvedValueOnce({ rows: [{ date: '2025-01-31', storage_byte_hours: 1500 }] })
      .mockResolvedValueOnce({ rows: [{ date: '2025-01-31', storage_byte_hours: 1200 }] })
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T18:00:00Z') })
    await expect(repairPage({ query } as unknown as Client, live.app_id, 0, 1, true, head, true))
      .rejects.toThrow('existing-history-mismatch 2025-01-31')
    expect(query).toHaveBeenLastCalledWith('ROLLBACK')
    expect(query.mock.calls.map(([sql]) => sql).join(' ')).not.toMatch(/INSERT INTO|replace_app_storage_hourly|upsert_version_meta/)
  })

  it('sends each repair session SET command as a single extended-protocol query', async () => {
    const query = vi.fn(async (_sql: string) => ({ rows: [] }))
    await configureRepairSession({ query } as unknown as Client)
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      "SET timezone='UTC'",
      "SET statement_timeout='15s'",
      "SET lock_timeout='2s'",
    ])
    expect(query.mock.calls.every(([sql]) => !sql.includes(';'))).toBe(true)
  })
})
