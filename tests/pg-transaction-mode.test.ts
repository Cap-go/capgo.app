import { localEventClient } from '../scripts/local-postgres-events.ts'
import { runSqlScript } from '../scripts/run-sql-script.ts'
import { consoleRoleSetupSql } from '../supabase/functions/_backend/private/console_query_run.ts'
import type { Context } from 'hono'
import { env } from 'node:process'
import { sql } from '../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import { Client, Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { describe, expect, it, vi } from 'vitest'
import { closeClient as closePluginClient, createLazyPgClient, getPgExecutor as getPluginPgExecutor, getPgClient as getPluginPgClient, withReadOnlyPgTransientRetry } from '../supabase/functions/_backend/plugin_runtime/utils/pg.ts'
import { BEGIN_WRITE_TRANSACTION_SQL, beginWriteTransaction, checkoutPgClient, closeClient, getPgExecutor, getPgClient, releasePgClient, withPgTransaction } from '../supabase/functions/_backend/utils/pg.ts'

const runtime = vi.hoisted(() => ({ key: 'node' }))
vi.mock('hono/adapter', async importOriginal => ({
  ...await importOriginal<typeof import('hono/adapter')>(),
  env: (c: Context) => c.env,
  getRuntimeKey: () => runtime.key,
}))

const connectionString = env.SUPABASE_DB_URL ?? env.DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

function context() {
  const variables = new Map<string, unknown>([['requestId', 'test-transaction-mode']])
  return {
    env: {
      HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString },
      CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true',
      SB_REGION: 'eu-west-3',
    },
    get: (key: string) => variables.get(key),
    set: (key: string, value: unknown) => variables.set(key, value),
    header: vi.fn(),
    req: { header: () => undefined, raw: Object.assign(new Request('https://example.test/updates'), { cf: { continent: 'EU', country: 'FR' } }) },
    res: new Response(null),
  } as unknown as Context
}

describe('pooled PostgreSQL transaction access modes', () => {
  it.each([
    ['API', 'node', getPgClient, closeClient],
    ['API', 'workerd', getPgClient, closeClient],
  ] as const)('never pins a transaction for %s primary reads in %s', async (_name, runtimeKey, create, close) => {
    runtime.key = runtimeKey
    const c = context()
    const reader = await create(c, true)
    try {
      // A request-long BEGIN READ ONLY pins one Hyperdrive origin connection per
      // in-flight request and exhausts the primary pool; reads must stay idle.
      await reader.query('SELECT 1')
      expect((await reader.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid).not.toEqual((await reader.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid)
      expect((await reader.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('off')
    }
    finally {
      await close(c, reader)
      if (runtimeKey === 'workerd')
        await reader.end()
      runtime.key = 'node'
    }
  })

  it.each([[getPgClient, closeClient], [getPluginPgClient, closePluginClient]])('opens replica reader transactions read-only and closes them (%#)', async (create, close) => {
    const c = context()
    c.env.HYPERDRIVE_CAPGO_READ_EU = { connectionString }
    const reader = await create(c, true)
    try {
      await withPgTransaction(reader, async (client) => {
        expect((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on')
      })
      await getPgExecutor(reader, { logger: false }).transaction(async (tx) => {
        expect((await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)).rows[0]).toMatchObject({ transaction_read_only: 'on' })
      })
      const upgrade = vi.fn(async () => undefined)
      await expect(getPgExecutor(reader, { logger: false }).transaction(upgrade, { accessMode: 'read write' })).rejects.toThrow('read-only client')
      expect(upgrade).not.toHaveBeenCalled()
      const client = await checkoutPgClient(reader)
      expect((await client.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid).not.toEqual((await client.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid)
      releasePgClient(reader, client)
    }
    finally {
      await close(c, reader)
    }
  })

  it('starts raw writer transactions read-write even on a contaminated backend', async () => {
    const pool = new Pool({ connectionString, max: 1 })
    try {
      await pool.query('SET default_transaction_read_only = on')
      const backend = (await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      await withPgTransaction(pool, async (client) => {
        expect((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid).toBe(backend)
        expect((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('off')
        await client.query('CREATE TEMP TABLE transaction_writer (id int)')
      })
      // The transaction override must not mutate session defaults either.
      expect((await pool.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('on')
    }
    finally {
      await pool.end()
    }
  })

  it('starts PgExecutor writer transactions read-write on a contaminated backend', async () => {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      await client.query('SET default_transaction_read_only = on')
      await getPgExecutor(client, { logger: false }).transaction(async (tx) => {
        expect((await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)).rows[0]).toMatchObject({ transaction_read_only: 'off' })
        await tx.execute(sql`CREATE TEMP TABLE executor_writer (id int)`)
      })
      expect((await client.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('on')
    }
    finally {
      await client.end()
    }
  })

  it.each([
    ['API', 'node', getPgClient, closeClient],
    ['API', 'workerd', getPgClient, closeClient],
    ['plugin', 'node', getPluginPgClient, closePluginClient],
    ['plugin', 'workerd', getPluginPgClient, closePluginClient],
  ] as const)('recovers autocommit writes and heals a contaminated backend for %s writers in %s', async (_name, runtimeKey, create, close) => {
    runtime.key = runtimeKey
    const c = context()
    const writer = await create(c, false)
    try {
      await writer.query('SET default_transaction_read_only = on')
      expect((await writer.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('on')

      // Autocommit write (both raw pg.query and PgExecutor execute) must succeed and heal the session.
      await writer.query('CREATE TEMP TABLE autocommit_writer_raw (id int)')
      expect((await writer.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('off')

      await writer.query('SET default_transaction_read_only = on')
      await getPgExecutor(writer, { logger: false }).execute(sql`CREATE TEMP TABLE autocommit_writer_executor (id int)`)
      expect((await writer.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('off')

      // Explicit read-only transactions on a read-write client must still reject writes.
      await expect(getPgExecutor(writer, { logger: false }).transaction(async (tx) => {
        await tx.execute(sql`CREATE TEMP TABLE forbidden_ro_tx_write (id int)`)
      }, { accessMode: 'read only' })).rejects.toMatchObject({ code: '25006' })
    }
    finally {
      await close(c, writer)
      if (runtimeKey === 'workerd')
        await writer.end()
      runtime.key = 'node'
    }
  })

  it('bounds idle time inside PgExecutor transactions without leaking to the session', async () => {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      await getPgExecutor(client, { logger: false }).transaction(async (tx) => {
        expect((await tx.execute<{ idle_in_transaction_session_timeout: string }>(sql`SHOW idle_in_transaction_session_timeout`)).rows[0]).toMatchObject({ idle_in_transaction_session_timeout: '15s' })
      })
      expect((await client.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout).toBe('0')
    }
    finally {
      await client.end()
    }
  })

  it('bounds idle time on raw write BEGIN in one round trip', async () => {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      expect(BEGIN_WRITE_TRANSACTION_SQL).toMatch(/^BEGIN READ WRITE; SET LOCAL idle_in_transaction_session_timeout = 15000$/)
      await beginWriteTransaction(client)
      expect((await client.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout).toBe('15s')
      expect((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('off')
      await client.query('ROLLBACK')
      expect((await client.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout).toBe('0')
    }
    finally {
      await client.end()
    }
  })

  it('bounds idle time inside withPgTransaction without a separate SET after BEGIN', async () => {
    const c = context()
    const pool = await getPgClient(c, false)
    try {
      await withPgTransaction(pool, async (client) => {
        expect((await client.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout).toBe('15s')
        expect((await client.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('10s')
      })
      expect((await pool.query('SHOW idle_in_transaction_session_timeout')).rows[0].idle_in_transaction_session_timeout).toBe('0')
    }
    finally {
      await closeClient(c, pool)
    }
  })

  it('rejects instead of crashing when the server kills a checked-out transaction client', async () => {
    const c = context()
    const pool = await getPgClient(c, false)
    const admin = new Client({ connectionString })
    await admin.connect()
    try {
      await expect(getPgExecutor(pool, { logger: false }).transaction(async (tx) => {
        const { pid } = (await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)).rows[0]
        await admin.query('SELECT pg_terminate_backend($1)', [pid])
        // Let the socket close while the transaction is idle, as the idle timeout would.
        await new Promise(resolve => setTimeout(resolve, 200))
        await tx.execute(sql`SELECT 1`)
      })).rejects.toThrow()
    }
    finally {
      await admin.end()
      await closeClient(c, pool)
    }
  })

  it('preserves explicitly read-only PgExecutor transaction configuration', async () => {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      await getPgExecutor(client, { logger: false }).transaction(async (tx) => {
        expect((await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)).rows[0]).toMatchObject({ transaction_read_only: 'on' })
      }, { accessMode: 'read only', isolationLevel: 'repeatable read' })
    }
    finally {
      await client.end()
    }
  })

  it('preserves a lazy replica reader mode when starting a PgExecutor transaction', async () => {
    const c = context()
    c.env.HYPERDRIVE_CAPGO_READ_EU = { connectionString }
    c.set('requireReadReplica', true)
    const lazy = createLazyPgClient(c, true)
    try {
      expect(lazy.isConnected()).toBe(false)
      await getPluginPgExecutor(lazy.client, { logger: false }).transaction(async (tx) => {
        expect(c.get('databaseSource')).toBe('HYPERDRIVE_CAPGO_READ_EU')
        expect((await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)).rows[0]).toMatchObject({ transaction_read_only: 'on' })
      })
    }
    finally {
      await lazy.close()
    }
  })

  it('rejects a read-write upgrade through a lazy replica reader', async () => {
    const c = context()
    c.env.HYPERDRIVE_CAPGO_READ_EU = { connectionString }
    c.set('requireReadReplica', true)
    const lazy = createLazyPgClient(c, true)
    const run = vi.fn(async () => undefined)
    try {
      await expect(getPluginPgExecutor(lazy.client, { logger: false }).transaction(run, { accessMode: 'read write' })).rejects.toThrow('read-only client')
      expect(run).not.toHaveBeenCalled()
    }
    finally {
      await lazy.close()
    }
  })

  it('opens a lazy replica reader transaction read-only', async () => {
    const c = context()
    c.env.HYPERDRIVE_CAPGO_READ_EU = { connectionString }
    const lazy = createLazyPgClient(c, true)
    try {
      await getPluginPgExecutor(lazy.client, { logger: false }).transaction(async (tx) => {
        expect((await tx.execute<{ transaction_read_only: string }>(sql`SHOW transaction_read_only`)).rows[0]).toMatchObject({ transaction_read_only: 'on' })
      })
      expect((await lazy.client.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid).not.toEqual((await lazy.client.query('SELECT pg_current_xact_id() AS xid')).rows[0].xid)
    }
    finally {
      await lazy.close()
    }
  })
})

describe('standalone PostgreSQL driver', () => {
  it.each([true, false])('keeps quoted claims intact and clears role and timeouts on rollback (pipelined setup: %s)', async (pipelined) => {
    const pool = new Pool({ connectionString, max: 1 })
    const headers = { capgkey: "x'; SET LOCAL ROLE postgres; --\\☃" }
    try {
      const setup = consoleRoleSetupSql({ role: 'anon', headers })
      await expect(withPgTransaction(pool, async (client) => {
        if (!pipelined)
          await client.query(setup)
        const { rows } = await client.query(`SELECT current_user AS role, current_setting('request.headers')::json AS headers,
          current_setting('statement_timeout') AS timeout, current_setting('row_security') AS rls`)
        expect(rows[0]).toEqual({ role: 'anon', headers, timeout: '10s', rls: 'on' })
        throw new Error('abort test transaction')
      }, { appendSql: pipelined ? setup : undefined })).rejects.toThrow('abort test transaction')
      const { rows } = await pool.query(`SELECT current_user = session_user AS restored,
        nullif(current_setting('request.headers', true), '') AS headers, current_setting('statement_timeout') AS timeout`)
      expect(rows[0]).toEqual({ restored: true, headers: null, timeout: '0' })
    }
    finally {
      await pool.end()
    }
  })

  it('retries a read on a fresh connection when PostgreSQL closes the idle session', async () => {
    const admin = new Client({ connectionString })
    await admin.connect()
    let attempts = 0
    try {
      const value = await withReadOnlyPgTransientRetry(context(), 'test', async () => {
        const client = new Client({ connectionString })
        await client.connect()
        return { pgClient: client, pgSession: getPluginPgExecutor(client, { logger: false }), cleanup: () => client.end() }
      }, async ({ pgSession, pgClient }) => {
        attempts++
        if (attempts === 1) {
          const { rows } = await pgSession.execute(sql`SELECT pg_backend_pid() AS pid`)
          await admin.query('SELECT pg_terminate_backend($1)', [rows[0].pid])
          await vi.waitFor(() => expect((pgClient as Client).readyForQuery).toBe(false))
        }
        return (await pgSession.execute(sql`SELECT 42 AS value`)).rows[0].value
      })
      expect(value).toBe(42)
      expect(attempts).toBe(2)
    }
    finally {
      await admin.end()
    }
  })

  it('discards poisoned leases and rejects reuse of a released handle', async () => {
    const pool = new Pool({ connectionString, max: 1 })
    try {
      const first = await pool.connect()
      const pid = (await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      first.release(true)
      await expect(first.query('SELECT 1')).rejects.toThrow('not active')
      expect((await pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid).not.toBe(pid)
    }
    finally {
      await pool.end()
    }
  })

  it('delivers LISTEN messages and preserves Unicode across SQL script boundaries', async () => {
    const messages: string[][] = []
    const client = await localEventClient(connectionString, { notification: (channel, payload) => messages.push([channel, payload]) })
    try {
      await client.query('LISTEN capgo_driver_test')
      await runSqlScript(client, `SELECT '€;☃'; SELECT pg_notify('capgo_driver_test', $$a;b☃$$);`)
      await client.query('SELECT 1')
      expect(messages).toEqual([['capgo_driver_test', 'a;b☃']])
    }
    finally {
      await client.end()
    }
  })
})
