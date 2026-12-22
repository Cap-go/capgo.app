import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compileSql, sql } from '../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'

describe('PostgreSQL statements', () => {
  it('preserves pause instants in live reads and serialized plugin snapshots', async () => {
    const { readChannel, selectPluginStateChannels } = await import('../supabase/functions/_backend/plugin_runtime/utils/pluginStateSelects.ts')
    const { pgExecutor } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_executor.ts')
    const { Client } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    const { vi } = await import('vitest')
    const client = new Client()
    const timestamp = '2026-05-10T12:00:00.123456+02:00'
    vi.spyOn(client, 'query').mockImplementation(async () => ({
      command: 'SELECT', columns: ['channels', 'version_ref'], rowCount: 1,
      rows: [{ channels: { paused_at: timestamp, rollout_paused_at: null }, version_ref: null }],
    }))
    const db = pgExecutor(client)
    const row = await readChannel(db, 'test', { kind: 'id', channelId: 1 }, false, false)
    expect(row?.channels.paused_at).toEqual(new Date('2026-05-10T10:00:00.123Z'))
    const [snapshot] = await selectPluginStateChannels(db, 'test')
    expect(snapshot.channels).toEqual({ paused_at: '2026-05-10T10:00:00.123Z', rollout_paused_at: null })
  })

  it('binds nested fragments in order without trusting SQL-shaped JSON', () => {
    const data = { strings: ['DELETE FROM apps'], values: [] }
    const values = ['a', 'b']
    const clause = sql`name = ANY(${values}) AND metadata = ${data}`
    expect(compileSql(sql`SELECT '$1' FROM ${sql.identifier('a"b')} WHERE id = ${1} AND ${clause} OR id = ${2}`)).toEqual({
      sql: `SELECT '$1' FROM "a""b" WHERE id = $1 AND name = ANY($2) AND metadata = $3 OR id = $4`,
      params: [1, values, data, 2],
    })
  })

  it('numbers binds in joined fragments and supports an empty list', () => {
    const fields = ['id', 'name'].map(name => sql`${sql.identifier(name)} = ${name}`)
    expect(compileSql(sql.join(fields, sql`, `))).toEqual({ sql: '"id" = $1, "name" = $2', params: ['id', 'name'] })
    expect(compileSql(sql.join([]))).toEqual({ sql: '', params: [] })
  })

  it('uses only the standalone PostgreSQL driver across runtime and tooling', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'supabase/functions', 'cloudflare_workers', 'tests', 'scripts'], { encoding: 'utf8' })
    for (const file of files.split('\0').filter(file => /\.[cm]?[jt]s$/.test(file))) {
      const source = readFileSync(file, 'utf8')
      expect(source).not.toMatch(/(?:from\s+|import\()['"](?:npm:)?pg(?:@[^'"]+)?['"]/)
      if (!file.startsWith('supabase/functions/') && !file.startsWith('cloudflare_workers/'))
        continue
      const imports = source.matchAll(/['"](drizzle-orm[^'"]*)['"]/g)
      for (const [, specifier] of imports) {
        expect(['cloudflare_workers/terminal/lib/apikey.ts', 'supabase/functions/_backend/plugin_runtime/utils/pg_client.ts', 'supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts']).toContain(file)
        if (specifier === 'drizzle-orm/postgres/client/core')
          expect(['supabase/functions/_backend/plugin_runtime/utils/pg_client.ts', 'supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts']).toContain(file)
        else
          expect(specifier).toBe('drizzle-orm/postgres/client')
      }
    }
  })

  it('returns standalone Client handles directly in checkoutPgClient and withPgTransaction', async () => {
    const { vi } = await import('vitest')
    const { Client } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_client.ts')
    const { setPgAccessMode, TRANSACTION_IDLE_TIMEOUT_MS } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_transaction_mode.ts')
    const { checkoutPgClient, withPgTransaction } = await import('../supabase/functions/_backend/utils/pg.ts')
    const client = setPgAccessMode(new Client(), true)
    const connectSpy = vi.spyOn(client, 'connect')
    const queries: string[] = []
    vi.spyOn(client, 'query').mockImplementation(async (text: string) => {
      queries.push(text)
      return { command: 'SELECT', columns: [], rowCount: 0, rows: [] } as never
    })

    expect(await checkoutPgClient(client)).toBe(client)
    expect(connectSpy).not.toHaveBeenCalled()

    await withPgTransaction(client, async (tx) => {
      expect(tx).toBe(client)
      await tx.query('SHOW transaction_read_only')
    })

    expect(connectSpy).not.toHaveBeenCalled()
    expect(queries).toEqual([
      `BEGIN READ ONLY; SET LOCAL statement_timeout = 10000; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`,
      'SHOW transaction_read_only',
      'COMMIT',
    ])
  })
})

describe('PostgreSQL connection URL compatibility', () => {
  it.each(['direct', 'postgres'])('starts %s negotiation with the correct wire packet', async (mode) => {
    const { Client, Pool } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    const packets: string[] = []
    const server = createServer((socket) => {
      let prefix = ''
      socket.on('data', (chunk) => {
        prefix += Buffer.from(chunk).toString('hex')
        if (prefix.length >= 16) {
          packets.push(prefix.slice(0, 16))
          socket.end('N')
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string')
        throw new Error('Expected TCP listener')
      const connectionString = `postgres://fixture@127.0.0.1:${address.port}/db?sslmode=require&sslnegotiation=${mode}`
      for (const Driver of [Client, Pool]) {
        const client = new Driver({ connectionString, connectionTimeoutMillis: 1500 })
        try {
          await expect(client.connect()).rejects.toThrow()
        }
        finally {
          await client.end()
        }
      }
      // TLS Handshake record or PostgreSQL SSLRequest.
      const expected = mode === 'direct' ? /^1603/ : /^0000000804d2162f$/
      expect(packets).toEqual([expect.stringMatching(expected), expect.stringMatching(expected)])
    }
    finally {
      server.close()
    }
  })

  it.skipIf(process.platform === 'win32').each(['query', 'authority', 'environment'])('uses a PostgreSQL Unix socket from the %s', async (source) => {
    const { vi } = await import('vitest')
    const { Client, Pool } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    const dir = mkdtempSync(join(tmpdir(), 'pg-socket-'))
    const packets: string[] = []
    const server = createServer((socket) => {
      socket.once('data', (data) => {
        packets.push(Buffer.from(data).subarray(4, 8).toString('hex'))
        socket.end()
      })
    })
    try {
      server.listen(join(dir, '.s.PGSQL.5444'))
      await once(server, 'listening')
      const encoded = encodeURIComponent(dir)
      const urls = {
        query: `postgres:///db?user=fixture&host=${encoded}&port=5444&ssl=0`,
        authority: `postgres://fixture@${encoded}:5444/db`,
        environment: 'postgres:///db',
      }
      vi.stubEnv('PGHOST', source === 'environment' ? dir : '127.0.0.1')
      vi.stubEnv('PGPORT', source === 'environment' ? '5444' : '5446')
      vi.stubEnv('PGSSLMODE', 'disable')
      const connectionString = urls[source as keyof typeof urls]
      for (const Driver of [Client, Pool]) {
        const client = new Driver({ connectionString, connectionTimeoutMillis: 1000 })
        try {
          await expect(client.connect()).rejects.toThrow()
        }
        finally {
          await client.end()
        }
      }
      expect(packets).toEqual(['00030000', '00030000'])
    }
    finally {
      server.close()
      vi.unstubAllEnvs()
      rmdirSync(dir)
    }
  })

  it('retains startup options and validates timeout values before composition', async () => {
    const { vi } = await import('vitest')
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    vi.stubEnv('PGOPTIONS', '-c search_path=public')
    try {
      const connectionString = 'postgres:///db?statement_timeout=2s&lock_timeout=300&idle_in_transaction_session_timeout=400ms'
      expect(postgresConnectionSettings({ connectionString }).options).toBe('-c search_path=public -c statement_timeout=2s -c lock_timeout=300 -c idle_in_transaction_session_timeout=400ms')
      expect(postgresConnectionSettings({ connectionString: connectionString + '&options=-c%20timezone=UTC' }).options).toMatch(/^-c timezone=UTC /)
      expect(() => postgresConnectionSettings({ connectionString: 'postgres:///db?lock_timeout=2%20-c%20timezone=UTC' })).toThrow('Invalid PostgreSQL lock_timeout')
    }
    finally {
      vi.unstubAllEnvs()
    }
  })

  it('resolves PostgreSQL socket directories with the configured port', async () => {
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    expect(postgresConnectionSettings({ connectionString: 'postgres:///db?host=%2Ftmp%2F&port=5444' }).path).toBe('/tmp/.s.PGSQL.5444')
    expect(postgresConnectionSettings({ host: '/tmp', port: 5445 }).path).toBe('/tmp/.s.PGSQL.5445')
  })

  it('decodes query credentials once and selects direct TLS only when requested', async () => {
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    const connectionString = 'postgres://localhost/db?user=fixture&password=a%2Bb%2525&sslnegotiation=direct'
    const settings = postgresConnectionSettings({ connectionString })
    expect(settings.user).toBe('fixture')
    expect(settings.password).toBe('a+b%25')
    expect(settings.url).not.toContain('password')
    expect(settings.transport?.connect).toBeTypeOf('function')
    expect(postgresConnectionSettings({ connectionString: 'postgres://localhost/db?sslnegotiation=postgres' }).transport).toBeUndefined()
    expect(() => postgresConnectionSettings({ connectionString: connectionString + '&sslmode=disable' })).toThrow('requires TLS')

    const emptyCreds = postgresConnectionSettings({ connectionString: 'postgres://alice:secret@127.0.0.1:5432/db?user=&password=' })
    expect(emptyCreds.user).toBe('')
    expect(emptyCreds.password).toBe('')
    expect(emptyCreds.url).not.toContain('user=')
    expect(emptyCreds.url).not.toContain('password=')
  })

  it('preserves verified TLS by default and explicit plaintext and libpq options', async () => {
    const { postgresConnectionSettings } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
    const postgresTls = (config: Parameters<typeof postgresConnectionSettings>[0]) => postgresConnectionSettings(config).ssl
    const tls = (params: string) => postgresTls({ connectionString: `postgres://localhost/db?${params}` })
    for (const mode of ['sslmode=require', 'sslmode=prefer', 'sslmode=verify-ca', 'sslmode=verify-full', 'ssl=true', 'ssl=1']) {
      expect(tls(mode)).toEqual({ rejectUnauthorized: true })
    }
    expect(tls('ssl=0')).toBe(false)
    expect(tls('sslmode=disable')).toBe(false)
    expect(tls('sslmode=require&uselibpqcompat=true')).toEqual({ rejectUnauthorized: false })
    expect(tls('sslmode=no-verify')).toEqual({ rejectUnauthorized: false })
    expect(postgresTls({ ssl: true })).toBe('verify-full')
    expect(postgresTls({ ssl: { ca: 'private CA' } })).toEqual({ ca: 'private CA' })
  })
})
