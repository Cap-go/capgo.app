import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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
    const files = execFileSync('git', ['ls-files', '-z', 'supabase/functions', 'cloudflare_workers', 'tests', 'scripts', 'read_replicate'], { encoding: 'utf8' })
    for (const file of files.split('\0').filter(file => /\.[cm]?[jt]s$/.test(file))) {
      const source = readFileSync(file, 'utf8')
      expect(source).not.toMatch(/(?:from\s+|import\()['"](?:npm:)?pg(?:@[^'"]+)?['"]/)
      if (!file.startsWith('supabase/functions/') && !file.startsWith('cloudflare_workers/'))
        continue
      const imports = source.matchAll(/['"](drizzle-orm[^'"]*)['"]/g)
      for (const [, specifier] of imports) {
        expect(['cloudflare_workers/terminal/lib/apikey.ts', 'supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts']).toContain(file)
        expect(specifier).toBe('drizzle-orm/postgres/client')
      }
    }
  })
})

describe('PostgreSQL connection URL compatibility', () => {
  it('preserves verified TLS by default and explicit plaintext and libpq options', async () => {
    const { postgresTls } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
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
