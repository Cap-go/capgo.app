import type { PgQueryOptions } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DRIZZLE_CONNECTION_SYMBOL, encodeMockQueryResult } from './support/reylo-mock-client.ts'
import { TERMINAL_IDLE_MS, TERMINAL_MAX_SESSION_MINUTES } from '../cloudflare_workers/terminal/lib/constants.ts'
import { nextSessionAlarmAtMs, sessionAlarmAtMs, teardownReasonAtAlarm } from '../cloudflare_workers/terminal/lib/security.ts'
import {
  type FinalizeSession,
  finalizeOrScheduleRetry,
  PENDING_FINISH_FAST_ATTEMPTS,
  PENDING_FINISH_MAX_ATTEMPTS,
  PENDING_FINISH_RETRY_MS,
  PENDING_FINISH_SLOW_RETRY_MS,
  readPendingFinish,
  readPendingFinishState,
  resolveSessionStartedAtMs,
  type TeardownStorage,
} from '../cloudflare_workers/terminal/lib/teardown.ts'

const pgQueries = vi.hoisted(() => ({
  calls: [] as Array<{ sql: string, params: unknown[], txOptions?: { readOnly?: boolean } }>,
  rows: [] as unknown[],
}))

interface MockTerminalConn {
  [DRIZZLE_CONNECTION_SYMBOL]: true
  isPooled: false
  end: () => Promise<void>
  query: (sql: string, params?: unknown[], options?: PgQueryOptions) => Promise<unknown>
  transaction: (options: { readOnly?: boolean } | undefined, issue: (tx: MockTerminalConn) => Promise<unknown>) => Promise<unknown>
}

vi.mock('drizzle-orm/postgres/client', () => ({
  connect: async () => {
    const conn: MockTerminalConn = {
      [DRIZZLE_CONNECTION_SYMBOL]: true,
      isPooled: false,
      async end() {},
      async query(sql: string, params: unknown[] = [], options?: PgQueryOptions) {
        pgQueries.calls.push({ sql, params })
        return encodeMockQueryResult({ rows: pgQueries.rows as Record<string, unknown>[] }, options)
      },
      async transaction(options: { readOnly?: boolean } | undefined, issue: (tx: MockTerminalConn) => Promise<unknown>) {
        pgQueries.calls.push({ sql: options?.readOnly === false ? 'BEGIN READ WRITE' : 'BEGIN', params: [], txOptions: options })
        try {
          const results = await issue(conn)
          pgQueries.calls.push({ sql: 'COMMIT', params: [] })
          return results
        }
        catch (error) {
          pgQueries.calls.push({ sql: 'ROLLBACK', params: [] })
          throw error
        }
      },
    }
    return conn
  },
}))

function memoryStorage() {
  const data = new Map<string, unknown>()
  const alarms: number[] = []
  const storage: TeardownStorage = {
    get: async <T>(key: string) => data.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => {
      data.set(key, value)
    },
    delete: async (key: string) => data.delete(key),
    setAlarm: async (ms: number) => {
      alarms.push(ms)
    },
  }
  return { storage, alarms }
}

beforeEach(() => {
  pgQueries.calls = []
  pgQueries.rows = []
})

describe('terminal teardown finish retry', () => {
  it('retries a failed DB finish with the original teardown time, not the retry time', async () => {
    const { storage, alarms } = memoryStorage()
    const teardownAt = 1_800_000_000_000
    const finalize = vi.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db still down'))
      .mockResolvedValueOnce({ finalized: true })

    // Teardown: DB write fails, retry is scheduled.
    let now = teardownAt
    expect(await finalizeOrScheduleRetry({ storage, sessionKey: 'k', reason: 'client_end', endedAtMs: teardownAt, finalize, nowMs: () => now })).toBe(false)
    expect(alarms).toEqual([teardownAt + PENDING_FINISH_RETRY_MS])

    // Each alarm retry reads the pending finish (as TerminalSession.alarm does) and sends the stored time.
    for (const attempt of [1, 2]) {
      now = teardownAt + attempt * PENDING_FINISH_RETRY_MS
      const pending = await readPendingFinish(storage)
      expect(pending).toEqual({ reason: 'client_end', endedAtMs: teardownAt, nextAttemptAtMs: now })
      await finalizeOrScheduleRetry({ storage, sessionKey: 'k', reason: pending!.reason, endedAtMs: pending!.endedAtMs, finalize, nowMs: () => now })
    }

    expect(finalize).toHaveBeenCalledTimes(3)
    for (const call of finalize.mock.calls)
      expect(call).toEqual(['k', 'client_end', teardownAt])
  })

  // Drives the alarm loop like TerminalSession.alarm(): retry while a retryable finish is pending.
  async function runRetryLoop(finalize: FinalizeSession, onExhausted = vi.fn()) {
    const { storage, alarms } = memoryStorage()
    const teardownAt = 1_800_000_000_000
    await finalizeOrScheduleRetry({ storage, sessionKey: 'k', reason: 'client_end', endedAtMs: teardownAt, finalize, nowMs: () => teardownAt, onExhausted })
    for (let i = 0; i < 400; i++) {
      const pending = await readPendingFinish(storage)
      if (!pending)
        break
      await finalizeOrScheduleRetry({ storage, sessionKey: 'k', reason: pending.reason, endedAtMs: pending.endedAtMs, finalize, nowMs: () => teardownAt, onExhausted })
    }
    return { storage, alarms, onExhausted }
  }

  it('retries quickly 5 times, then hourly for 7 days, then keeps an exhausted record', async () => {
    expect(PENDING_FINISH_FAST_ATTEMPTS).toBe(5)
    expect(PENDING_FINISH_MAX_ATTEMPTS).toBe(5 + 7 * 24)
    const finalize = vi.fn().mockRejectedValue(new Error('db down'))
    const { storage, alarms, onExhausted } = await runRetryLoop(finalize)
    const teardownAt = 1_800_000_000_000

    expect(finalize).toHaveBeenCalledTimes(PENDING_FINISH_MAX_ATTEMPTS)
    expect(alarms).toHaveLength(PENDING_FINISH_MAX_ATTEMPTS - 1)
    // Attempts 1-4 schedule 30 s retries; from the 5th failure on, retries are hourly.
    expect(alarms.slice(0, 4)).toEqual(Array.from({ length: 4 }, () => teardownAt + PENDING_FINISH_RETRY_MS))
    expect(alarms.slice(4).every(at => at === teardownAt + PENDING_FINISH_SLOW_RETRY_MS)).toBe(true)
    expect(await readPendingFinish(storage)).toBeNull()
    const exhausted = { reason: 'client_end', endedAtMs: teardownAt, attempts: PENDING_FINISH_MAX_ATTEMPTS, exhausted: true }
    expect(await readPendingFinishState(storage)).toEqual(exhausted)
    expect(onExhausted).toHaveBeenCalledTimes(1)
    expect(onExhausted).toHaveBeenCalledWith(exhausted)
  })

  it('a finish that recovers during the hourly phase bills the original teardown time', async () => {
    const finalize = vi.fn()
    for (let i = 0; i < 30; i++)
      finalize.mockRejectedValueOnce(new Error('db down'))
    finalize.mockResolvedValueOnce({ finalized: true })
    const { storage, onExhausted } = await runRetryLoop(finalize)

    expect(finalize).toHaveBeenCalledTimes(31)
    expect(finalize.mock.calls.every(call => call[2] === 1_800_000_000_000)).toBe(true)
    expect(await readPendingFinishState(storage)).toBeNull()
    expect(onExhausted).not.toHaveBeenCalled()
  })

  it('clears the retry state when a finish succeeds before the cap', async () => {
    const finalize = vi.fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ finalized: true })
    const { storage, alarms, onExhausted } = await runRetryLoop(finalize)

    expect(finalize).toHaveBeenCalledTimes(5)
    expect(alarms).toHaveLength(4)
    expect(await readPendingFinishState(storage)).toBeNull()
    expect(onExhausted).not.toHaveBeenCalled()
  })

  it('finalizeTerminalSession reports whether a session exists for the key', async () => {
    const { finalizeTerminalSession } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = [{ minutes: null }]
    expect(await finalizeTerminalSession({ connectionString: 'postgres://unused' }, 'k', 'client_end')).toEqual({ billedMinutes: 0, finalized: true, sessionExists: false })
    pgQueries.rows = [{ minutes: 0 }]
    expect(await finalizeTerminalSession({ connectionString: 'postgres://unused' }, 'k', 'client_end')).toEqual({ billedMinutes: 0, finalized: true, sessionExists: true })
  })

  it('consumeTerminalWsToken returns the live session start from the write, or null', async () => {
    const { consumeTerminalWsToken } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = [{ started_at_ms: '1796000000000' }]
    expect(await consumeTerminalWsToken({ connectionString: 'postgres://unused' }, 'k', 'h')).toBe(1_796_000_000_000)
    pgQueries.rows = [{ started_at_ms: null }]
    expect(await consumeTerminalWsToken({ connectionString: 'postgres://unused' }, 'k', 'h')).toBeNull()
  })

  it('finalizeTerminalSession sends the teardown time as p_ended_at', async () => {
    const { finalizeTerminalSession } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = [{ minutes: 5 }]
    const endedAtMs = Date.UTC(2026, 10, 27, 12, 0, 0)

    await finalizeTerminalSession({ connectionString: 'postgres://unused' }, 'k', 'client_end', endedAtMs)

    expect(pgQueries.calls).toHaveLength(4)
    expect(pgQueries.calls[2].sql).toMatch(/terminal_session_finish\(\s*\$1::text,\s*\$2::text,\s*\$3::timestamptz\s*\)/)
    expect(pgQueries.calls[2].params).toEqual(['k', 'client_end', '2026-11-27T12:00:00.000Z'])
  })
})

describe('terminal write RPCs reach the database, not the Hyperdrive cache', () => {
  const hyperdrive = { connectionString: 'postgres://unused' }

  async function expectWrappedInTransaction(fn: string, call: () => Promise<unknown>) {
    pgQueries.calls = []
    await call()
    expect(pgQueries.calls).toHaveLength(4)
    expect(pgQueries.calls[0]!.sql).toBe('BEGIN READ WRITE')
    expect(pgQueries.calls[0]!.txOptions).toEqual({ readOnly: false })
    expect(pgQueries.calls[1]!.sql).toBe('SET LOCAL statement_timeout = 10000')
    expect(pgQueries.calls[2]!.sql).toContain(`public.${fn}(`)
    expect(pgQueries.calls[3]!.sql).toBe('COMMIT')
  }

  it('runs reserve, set/consume ws token and finish inside BEGIN READ WRITE ... COMMIT', async () => {
    const apikey = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = [{ result: { ok: true }, ok: true, started_at_ms: '1796000000000', minutes: 1 }]
    await expectWrappedInTransaction('terminal_session_reserve', () => apikey.reserveTerminalSession(hyperdrive, {
      sessionKey: 'k',
      orgId: '11111111-1111-4111-8111-111111111111',
      appId: 'a',
      apikeyId: 1,
      maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES,
      maxConcurrency: 2,
    }))
    await expectWrappedInTransaction('terminal_session_set_ws_token', () => apikey.setTerminalWsToken(hyperdrive, 'k', 'h', 300))
    await expectWrappedInTransaction('terminal_session_consume_ws_token', () => apikey.consumeTerminalWsToken(hyperdrive, 'k', 'h'))
    await expectWrappedInTransaction('terminal_session_finish', () => apikey.finalizeTerminalSession(hyperdrive, 'k', 'client_end'))
  })

  it('waits for the local timeout before issuing the write and commits only after it resolves', async () => {
    const { queryInWriteTransaction } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    const events: string[] = []
    const tx = {
      async query(sql: string) {
        events.push(sql)
        await Promise.resolve()
        events.push('resolved')
        return { rows: [{ value: 1 }] }
      },
    }
    const client = {
      async transaction(_options: unknown, run: (conn: typeof tx) => Promise<unknown>) {
        const result = await run(tx)
        events.push('commit')
        return result
      },
    }
    await expect(queryInWriteTransaction(client as never, 'SELECT 1', [])).resolves.toEqual({ rows: [{ value: 1 }] })
    expect(events).toEqual(['SET LOCAL statement_timeout = 10000', 'resolved', 'SELECT 1', 'resolved', 'commit'])
  })

  it('rolls back and rethrows when the write fails', async () => {
    const { queryInWriteTransaction } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    const sqls: string[] = []
    const tx = {
      query: async (sql: string) => {
        sqls.push(sql)
        if (sql.startsWith('SELECT'))
          throw new Error('db down')
        return { rows: [] }
      },
    }
    const client = {
      transaction: async (options: { readOnly?: boolean } | undefined, issue: (conn: typeof tx) => Promise<unknown>) => {
        sqls.push(options?.readOnly === false ? 'BEGIN READ WRITE' : 'BEGIN')
        try {
          const results = await issue(tx)
          sqls.push('COMMIT')
          return results
        }
        catch (error) {
          sqls.push('ROLLBACK')
          throw error
        }
      },
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(queryInWriteTransaction(client as never, 'SELECT 1', [])).rejects.toThrow('db down')
      expect(JSON.parse(log.mock.calls[0]![0])).toEqual({ event: 'terminal_transaction_failed', phase: 'write', elapsed_ms: expect.any(Number) })
    }
    finally {
      log.mockRestore()
    }
    expect(sqls).toEqual(['BEGIN READ WRITE', 'SET LOCAL statement_timeout = 10000', 'SELECT 1', 'ROLLBACK'])
  })
})

describe('terminal session clock seeded from the DB reservation', () => {
  it('fires the max duration alarm at reservation started_at + max_duration, not at DO creation + max_duration', () => {
    const dbStartedAtMs = 1_800_000_000_000
    const doCreatedAtMs = dbStartedAtMs + 7 * 60_000
    const startedAtMs = resolveSessionStartedAtMs(dbStartedAtMs, doCreatedAtMs, doCreatedAtMs)
    const expiresAtMs = dbStartedAtMs + TERMINAL_MAX_SESSION_MINUTES * 60_000

    expect(startedAtMs).toBe(dbStartedAtMs)
    expect(sessionAlarmAtMs(startedAtMs, TERMINAL_MAX_SESSION_MINUTES)).toBe(expiresAtMs)
    // Active right before expiry: the next alarm is capped at the DB expiry.
    expect(nextSessionAlarmAtMs(startedAtMs, TERMINAL_MAX_SESSION_MINUTES, TERMINAL_IDLE_MS, expiresAtMs - 60_000)).toBe(expiresAtMs)
    expect(teardownReasonAtAlarm(startedAtMs, TERMINAL_MAX_SESSION_MINUTES, expiresAtMs)).toBe('max_duration_alarm')
  })

  it('falls back to the stored start, then now, without a reservation time', () => {
    expect(resolveSessionStartedAtMs(undefined, 5_000, 9_000)).toBe(5_000)
    expect(resolveSessionStartedAtMs(undefined, 0, 9_000)).toBe(9_000)
    expect(resolveSessionStartedAtMs(Number.NaN, 0, 9_000)).toBe(9_000)
  })

  it('reserveTerminalSession returns the DB started_at from the reservation', async () => {
    const { reserveTerminalSession } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = [{ result: { ok: true, created: true, reused: false, started_at_ms: '1800000000000' } }]

    const reserved = await reserveTerminalSession({ connectionString: 'postgres://unused' }, {
      sessionKey: 'k',
      orgId: '11111111-1111-4111-8111-111111111111',
      appId: 'a',
      apikeyId: 1,
      maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES,
      maxConcurrency: 2,
    })

    expect(reserved.startedAtMs).toBe(1_800_000_000_000)
  })

  it('reserveTerminalSession passes on the key id a reused reservation was made with', async () => {
    const { reserveTerminalSession } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    const input = { sessionKey: 'k', orgId: '11111111-1111-4111-8111-111111111111', appId: 'a', apikeyId: 1, maxDurationMinutes: TERMINAL_MAX_SESSION_MINUTES, maxConcurrency: 2 }
    pgQueries.rows = [{ result: { ok: true, created: false, reused: true, started_at_ms: '1800000000000', apikey_id: 42 } }]
    expect((await reserveTerminalSession({ connectionString: 'postgres://unused' }, input)).reservedKeyId).toBe('42')
    pgQueries.rows = [{ result: { ok: true, created: false, reused: true, started_at_ms: '1800000000000', apikey_id: null } }]
    expect((await reserveTerminalSession({ connectionString: 'postgres://unused' }, input)).reservedKeyId).toBeUndefined()
  })

  it('activeTerminalSession returns started_at and the reserved length, null when inactive', async () => {
    const { activeTerminalSession } = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    const startedAt = Date.now() - 5 * 60_000
    pgQueries.rows = [{ status: 'active', started_at_ms: String(startedAt), max_duration_minutes: 30 }]
    expect(await activeTerminalSession({ connectionString: 'postgres://unused' }, 'k')).toEqual({ startedAtMs: startedAt, maxDurationMinutes: 30 })
    // Past its max duration, ended, or missing: not active.
    pgQueries.rows = [{ status: 'active', started_at_ms: String(Date.now() - 61 * 60_000), max_duration_minutes: 60 }]
    expect(await activeTerminalSession({ connectionString: 'postgres://unused' }, 'k')).toBeNull()
    pgQueries.rows = [{ status: 'ended', started_at_ms: String(startedAt), max_duration_minutes: 60 }]
    expect(await activeTerminalSession({ connectionString: 'postgres://unused' }, 'k')).toBeNull()
    pgQueries.rows = []
    expect(await activeTerminalSession({ connectionString: 'postgres://unused' }, 'k')).toBeNull()
  })

  it('session and key-binding reads carry no volatile function, so Hyperdrive can cache them', async () => {
    const apikey = await import('../cloudflare_workers/terminal/lib/apikey.ts')
    pgQueries.rows = []
    await apikey.activeTerminalSession({ connectionString: 'postgres://unused' }, 'k')
    expect(pgQueries.calls).toHaveLength(1)
    for (const call of pgQueries.calls)
      expect(call.sql).not.toMatch(/now\(|clock_timestamp|current_timestamp/i)
    const source = (await import('node:fs')).readFileSync('cloudflare_workers/terminal/lib/apikey.ts', 'utf8')
    expect(source).not.toMatch(/pg_catalog\.now\(\)/)
    expect(apikey.bindingValid(true, null, 1)).toBe(true)
    expect(apikey.bindingValid(null, '2000', 1_000)).toBe(true)
    expect(apikey.bindingValid(false, '500', 1_000)).toBe(false)
    expect(apikey.bindingValid(null, null, 1_000)).toBe(false)
  })
})
