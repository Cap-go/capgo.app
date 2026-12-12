import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compileSql, sql } from '../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'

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

  it('keeps ORM imports out of Workers and functions except the terminal driver', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'supabase/functions', 'cloudflare_workers'], { encoding: 'utf8' })
    for (const file of files.split('\0').filter(file => file.endsWith('.ts'))) {
      const source = readFileSync(file, 'utf8')
      const imports = source.matchAll(/['"](drizzle-orm[^'"]*)['"]/g)
      for (const [, specifier] of imports) {
        expect(file).toBe('cloudflare_workers/terminal/lib/apikey.ts')
        expect(specifier).toBe('drizzle-orm/postgres/client')
      }
    }
  })
})
