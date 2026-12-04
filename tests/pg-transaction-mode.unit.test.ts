import type { Client, Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import {
  BEGIN_WRITE_TRANSACTION_SQL,
  getPgAccessMode,
  isLeakedReadOnlyTransactionError,
  readOnlyStartupOptions,
  setPgAccessMode,
  wrapClientReadWriteQuery,
  wrapPoolReadWriteQuery,
} from '../supabase/functions/_backend/plugin_runtime/utils/pg_transaction_mode.ts'

function pgError(code: string, message: string) {
  return Object.assign(new Error(message), { code })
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

  it('detects leaked 25006 read-only errors without matching recovery standbys or other codes', () => {
    expect(isLeakedReadOnlyTransactionError(pgError('25006', 'cannot execute INSERT in a read-only transaction'))).toBe(true)
    expect(isLeakedReadOnlyTransactionError(pgError('25006', 'cannot execute UPDATE in a read-only transaction'))).toBe(true)
    expect(isLeakedReadOnlyTransactionError(pgError('25006', 'cannot execute INSERT during recovery'))).toBe(false)
    expect(isLeakedReadOnlyTransactionError(pgError('23505', 'duplicate key value violates unique constraint'))).toBe(false)
    expect(isLeakedReadOnlyTransactionError(null)).toBe(false)
  })

  it('recovers standalone Pool writes from 25006 inside BEGIN READ WRITE with zero happy-path overhead', async () => {
    const okResult = { rows: [{ id: 1 }], rowCount: 1 }
    const checkedOutQueries: unknown[][] = []
    const release = vi.fn()
    const checkedOut = {
      query: vi.fn(async (...args: unknown[]) => {
        checkedOutQueries.push(args)
        return okResult
      }),
      release,
    }
    const rawPoolQuery = vi.fn()
      .mockResolvedValueOnce({ rows: [{ ok: true }] })
      .mockRejectedValueOnce(pgError('25006', 'cannot execute INSERT in a read-only transaction'))
    const connect = vi.fn(async () => checkedOut)
    const pool = { query: rawPoolQuery, connect } as unknown as Pool
    const onRecover = vi.fn()

    wrapPoolReadWriteQuery(pool, onRecover)

    // Happy path: no extra connect or transaction wrapper.
    await expect(pool.query('SELECT 1')).resolves.toEqual({ rows: [{ ok: true }] })
    expect(connect).not.toHaveBeenCalled()
    expect(onRecover).not.toHaveBeenCalled()

    // Contaminated backend: retries once inside BEGIN READ WRITE on an exclusive checkout.
    await expect(pool.query('INSERT INTO daily_mau VALUES ($1)', [42])).resolves.toEqual(okResult)
    expect(onRecover).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(checkedOutQueries).toEqual([
      [BEGIN_WRITE_TRANSACTION_SQL],
      ['INSERT INTO daily_mau VALUES ($1)', [42]],
      ['COMMIT'],
    ])
    expect(release).toHaveBeenCalledWith(undefined)
  })

  it('preserves the original 25006 error when BEGIN READ WRITE fails with 0A000 on a real standby', async () => {
    const original = pgError('25006', 'cannot execute INSERT in a read-only transaction')
    const release = vi.fn()
    const checkedOut = {
      query: vi.fn(async () => {
        throw pgError('0A000', 'cannot set transaction read-write mode during recovery')
      }),
      release,
    }
    const pool = {
      query: vi.fn().mockRejectedValueOnce(original),
      connect: vi.fn(async () => checkedOut),
    } as unknown as Pool

    wrapPoolReadWriteQuery(pool)
    await expect(pool.query('INSERT INTO t VALUES (1)')).rejects.toBe(original)
    expect(release).toHaveBeenCalledWith(undefined)
  })

  it('rolls back and marks the PoolClient broken when recovery fails and ROLLBACK throws', async () => {
    const release = vi.fn()
    const constraintErr = pgError('23505', 'duplicate key')
    const checkedOut = {
      query: vi.fn(async (sqlText: string) => {
        if (sqlText === BEGIN_WRITE_TRANSACTION_SQL)
          return { rows: [] }
        if (sqlText === 'ROLLBACK')
          throw new Error('socket closed')
        throw constraintErr
      }),
      release,
    }
    const pool = {
      query: vi.fn().mockRejectedValueOnce(pgError('25006', 'cannot execute INSERT in a read-only transaction')),
      connect: vi.fn(async () => checkedOut),
    } as unknown as Pool

    wrapPoolReadWriteQuery(pool)
    await expect(pool.query('INSERT INTO t VALUES (1)')).rejects.toBe(constraintErr)
    expect(release).toHaveBeenCalledWith(true)
  })

  it('recovers idle Client writes on an isolated retry connection and skips explicit transactions', async () => {
    const retryCalls: unknown[][] = []
    const retryClient = {
      query: vi.fn(async (...args: unknown[]) => {
        retryCalls.push(args)
        return { rows: [{ updated: true }] }
      }),
    } as unknown as Client
    const connectRetry = vi.fn(async () => retryClient)
    const onRecover = vi.fn()
    const onRetryClientDone = vi.fn()

    let txStatus = 'I'
    const baseClient = {
      getTransactionStatus: () => txStatus,
      query: vi.fn(async () => {
        throw pgError('25006', 'cannot execute UPDATE in a read-only transaction')
      }),
    } as unknown as Client

    const wrappedQuery = wrapClientReadWriteQuery(baseClient, connectRetry, { onRecover, onRetryClientDone })

    // Idle client -> recovers on isolated retry client.
    await expect(wrappedQuery('UPDATE delta_files SET file_size = $1', [123])).resolves.toEqual({ rows: [{ updated: true }] })
    expect(onRecover).toHaveBeenCalledTimes(1)
    expect(connectRetry).toHaveBeenCalledTimes(1)
    expect(retryCalls).toEqual([
      [BEGIN_WRITE_TRANSACTION_SQL],
      ['UPDATE delta_files SET file_size = $1', [123]],
      ['COMMIT'],
    ])
    expect(onRetryClientDone).toHaveBeenCalledWith(retryClient, false)

    // Inside an explicit (failed) transaction -> never overrides READ ONLY transaction.
    txStatus = 'E'
    await expect(wrappedQuery('UPDATE delta_files SET file_size = $1', [456])).rejects.toMatchObject({ code: '25006' })
    expect(connectRetry).toHaveBeenCalledTimes(1)
  })

  it('passes callback and submittable queries through without wrapping', () => {
    const submittable = { submit: vi.fn() }
    const rawQuery = vi.fn((arg: unknown) => arg)
    const pool = { query: rawQuery, connect: vi.fn() } as unknown as Pool
    wrapPoolReadWriteQuery(pool)

    expect(pool.query(submittable as never)).toBe(submittable)
    const cb = vi.fn()
    pool.query('SELECT 1', cb)
    expect(rawQuery).toHaveBeenCalledWith('SELECT 1', cb)
  })
})
