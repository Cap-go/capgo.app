import { describe, expect, it } from 'vitest'
import { compileSql, sql } from '../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'

describe('PostgreSQL statements', () => {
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
})

describe('PostgreSQL connection URL compatibility', () => {
  it('preserves verified TLS by default and explicit plaintext and libpq options', async () => {
    const { postgresConnectionSettings } = await import('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts')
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
