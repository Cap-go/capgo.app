import { EventEmitter } from 'node:events'
import type { Client, Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { describe, expect, it, vi } from 'vitest'
import { BEGIN_WRITE_TRANSACTION_SQL, getPgAccessMode, readOnlyStartupOptions, setPgAccessMode } from '../supabase/functions/_backend/plugin_runtime/utils/pg_transaction_mode.ts'

function readOnlyError(message = 'cannot execute INSERT in a read-only transaction') {
  return Object.assign(new Error(message), { code: '25006' })
}

function createFakeClient(handler: (sql: string, values?: unknown[]) => Promise<unknown> | unknown) {
  let txStatus: string | null = 'I'
  const queries: Array<{ sql: string, values?: unknown[] }> = []
  const rawQuery = vi.fn(async (sqlOrConfig: unknown, values?: unknown[]) => {
    const sql = typeof sqlOrConfig === 'string'
      ? sqlOrConfig
      : String((sqlOrConfig as { text?: unknown }).text ?? '')
    queries.push({ sql, values })
    if (sql.startsWith('BEGIN READ WRITE')) {
      const result = await handler(sql, values)
      txStatus = 'T'
      return result
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      const result = await handler(sql, values)
      txStatus = 'I'
      return result
    }
    try {
      return await handler(sql, values)
    }
    catch (error) {
      if (txStatus === 'T')
        txStatus = 'E'
      throw error
    }
  })
  const client = Object.assign(new EventEmitter(), {
    connect: vi.fn(),
    query: rawQuery,
    getTransactionStatus: () => txStatus,
    setTxStatus: (status: string | null) => { txStatus = status },
    queries,
    rawQuery,
  })
  return client
}

describe('pg access modes', () => {
  it.each(['HYPERDRIVE_CAPGO_DIRECT_EU', 'sb_pooler_main', 'direct', 'unknown'])('never sends a read-only startup default to shared %s connections', (source) => {
    expect(readOnlyStartupOptions(source, true)).toBeUndefined()
  })

  it('preserves dedicated replica startup protection', () => {
    expect(readOnlyStartupOptions('HYPERDRIVE_CAPGO_READ_EU', true)).toBe('-c default_transaction_read_only=on')
    expect(readOnlyStartupOptions('HYPERDRIVE_CAPGO_READ_EU', false)).toBeUndefined()
  })

  it('marks primary readers without checking out or querying a connection', () => {
    const pool = { connect: vi.fn(), query: vi.fn() } as unknown as Pool
    expect(setPgAccessMode(pool, true)).toBe(pool)
    expect(getPgAccessMode(pool)).toBe('read only')
    expect(pool.connect).not.toHaveBeenCalled()
    expect(pool.query).not.toHaveBeenCalled()

    const client = { query: vi.fn() } as unknown as Client
    expect(setPgAccessMode(client, false)).toBe(client)
    expect(getPgAccessMode(client)).toBe('read write')
    expect(client.query).not.toHaveBeenCalled()
  })

  it('retries an autocommit write that hits 25006 inside BEGIN READ WRITE and resets the session', async () => {
    let poisoned = true
    const fake = createFakeClient((sql) => {
      if (sql.includes('RESET default_transaction_read_only')) {
        poisoned = false
        return { rows: [] }
      }
      if (sql.startsWith('INSERT') && poisoned)
        throw readOnlyError()
      return { rows: [{ ok: true }] }
    })

    setPgAccessMode(fake as unknown as Client, false)
    // Calling setPgAccessMode a second time (e.g. reused Hyperdrive client) must not double-wrap.
    setPgAccessMode(fake as unknown as Client, false)

    const result = await fake.query('INSERT INTO public.channel_devices VALUES ($1)', ['dev-1'])
    expect(result).toEqual({ rows: [{ ok: true }] })
    expect(poisoned).toBe(false)
    expect(fake.queries.map(q => q.sql)).toEqual([
      'INSERT INTO public.channel_devices VALUES ($1)',
      `${BEGIN_WRITE_TRANSACTION_SQL}; RESET default_transaction_read_only`,
      'INSERT INTO public.channel_devices VALUES ($1)',
      'COMMIT',
    ])
  })

  it('supports callback-style queries and Pool connect events on read-write pools', async () => {
    let poisoned = true
    const fakeClient = createFakeClient((sql) => {
      if (sql.includes('RESET default_transaction_read_only')) {
        poisoned = false
        return { rows: [] }
      }
      if (sql.startsWith('UPDATE') && poisoned)
        throw readOnlyError('cannot execute UPDATE in a read-only transaction')
      return { rowCount: 1 }
    })

    const emitter = new EventEmitter()
    const pool = Object.assign(emitter, {
      connect: vi.fn(),
      query: vi.fn(),
    }) as unknown as Pool

    setPgAccessMode(pool, false)
    emitter.emit('connect', fakeClient)

    const callbackResult = await new Promise((resolve, reject) => {
      ;(fakeClient.query as unknown as (sql: string, values: unknown[], cb: (err: unknown, res?: unknown) => void) => void)(
        'UPDATE public.apps SET last_version = $1',
        ['1.0.0'],
        (err, res) => (err ? reject(err) : resolve(res)),
      )
    })

    expect(callbackResult).toEqual({ rowCount: 1 })
    expect(poisoned).toBe(false)
    expect(fakeClient.queries.map(q => q.sql)).toEqual([
      'UPDATE public.apps SET last_version = $1',
      `${BEGIN_WRITE_TRANSACTION_SQL}; RESET default_transaction_read_only`,
      'UPDATE public.apps SET last_version = $1',
      'COMMIT',
    ])
  })

  it('serializes recovery when concurrent autocommit writes hit 25006 on one client', async () => {
    let poisoned = true
    let activeTx = false
    const fake = createFakeClient(async (sql) => {
      await Promise.resolve()
      if (sql.startsWith('BEGIN READ WRITE')) {
        expect(activeTx).toBe(false)
        activeTx = true
        poisoned = false
        return { rows: [] }
      }
      if (sql === 'COMMIT') {
        expect(activeTx).toBe(true)
        activeTx = false
        return { rows: [] }
      }
      if (sql.startsWith('INSERT') && !activeTx && poisoned)
        throw readOnlyError()
      return { rows: [{ sql }] }
    })

    setPgAccessMode(fake as unknown as Client, false)

    const [r1, r2] = await Promise.all([
      fake.query('INSERT INTO t VALUES (1)'),
      fake.query('INSERT INTO t VALUES (2)'),
    ])

    expect(r1).toEqual({ rows: [{ sql: 'INSERT INTO t VALUES (1)' }] })
    expect(r2).toEqual({ rows: [{ sql: 'INSERT INTO t VALUES (2)' }] })
    expect(activeTx).toBe(false)
  })

  it('never recovers on read-only clients, inside explicit transactions, or on transaction control SQL', async () => {
    const roClient = createFakeClient(() => {
      throw readOnlyError()
    })
    setPgAccessMode(roClient as unknown as Client, true)
    await expect(roClient.query('INSERT INTO t VALUES (1)')).rejects.toMatchObject({ code: '25006' })
    expect(roClient.queries).toHaveLength(1)

    const inTxClient = createFakeClient(() => {
      throw readOnlyError()
    })
    setPgAccessMode(inTxClient as unknown as Client, false)
    inTxClient.setTxStatus('T')
    await expect(inTxClient.query('INSERT INTO t VALUES (1)')).rejects.toMatchObject({ code: '25006' })
    expect(inTxClient.queries).toHaveLength(1)

    const txControlClient = createFakeClient(() => {
      throw readOnlyError()
    })
    setPgAccessMode(txControlClient as unknown as Client, false)
    await expect(txControlClient.query('/* comment */ BEGIN READ ONLY; INSERT INTO t VALUES (1)')).rejects.toMatchObject({ code: '25006' })
    expect(txControlClient.queries).toHaveLength(1)
  })

  it('rethrows the original error when BEGIN READ WRITE itself fails (e.g. standby in recovery)', async () => {
    const original = readOnlyError('cannot execute INSERT in a read-only transaction')
    const fake = createFakeClient((sql) => {
      if (sql.startsWith('BEGIN READ WRITE'))
        throw readOnlyError('cannot set transaction read-write mode during recovery')
      throw original
    })
    setPgAccessMode(fake as unknown as Client, false)

    await expect(fake.query('INSERT INTO t VALUES (1)')).rejects.toBe(original)
    expect(fake.queries.map(q => q.sql)).toEqual([
      'INSERT INTO t VALUES (1)',
      `${BEGIN_WRITE_TRANSACTION_SQL}; RESET default_transaction_read_only`,
    ])
  })

  it('rolls back cleanly and surfaces the retry error if the retried write fails for another reason', async () => {
    let attempts = 0
    const uniqueErr = Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' })
    const fake = createFakeClient((sql) => {
      if (sql.startsWith('INSERT')) {
        attempts++
        throw attempts === 1 ? readOnlyError() : uniqueErr
      }
      return { rows: [] }
    })
    setPgAccessMode(fake as unknown as Client, false)

    await expect(fake.query('INSERT INTO t VALUES (1)')).rejects.toBe(uniqueErr)
    expect(fake.queries.map(q => q.sql)).toEqual([
      'INSERT INTO t VALUES (1)',
      `${BEGIN_WRITE_TRANSACTION_SQL}; RESET default_transaction_read_only`,
      'INSERT INTO t VALUES (1)',
      'ROLLBACK',
    ])
  })
})
