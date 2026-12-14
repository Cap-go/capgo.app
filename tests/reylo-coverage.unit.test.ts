import type { DynamicTemplate } from '../scripts/reylo-coverage.ts'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { coverTemplates, expandTemplate, validateAnalytics } from '../scripts/reylo-coverage.ts'
import { extractQueries } from '../scripts/reylo.ts'

function templates(source: string) {
  const found: DynamicTemplate[] = []
  extractQueries('example.ts', source, found)
  expect(found.length).toBeGreaterThan(0)
  return found
}

describe('Reylo template coverage', () => {
  it('checks a shared SQL prefix together with the caller suffix', () => {
    const source = 'const base = "SELECT id FROM apps"; db.query(`${base} WHERE app_id = $1`)'
    expect(extractQueries('example.ts', source).queries.map(q => q.sql)).toEqual(['SELECT id FROM apps', 'SELECT id FROM apps WHERE app_id = $1'])
  })

  it('requires both the identifier and assignment in an interpolated UPDATE', () => {
    const input = templates('tx.query(`UPDATE "public".${table} AS t SET ${assignments} WHERE id = $1`)')
    expect(() => coverTemplates(input, {}, {}, (_, node) => expandTemplate(node, { table: 'apps' }))).toThrow('example.ts:1')
    const report = coverTemplates(input, {}, {}, (_, node) => expandTemplate(node, { table: ['apps', 'orgs'], assignments: ['name = $2', 'logo = $2'] }))
    expect(report.cases.map(c => c.sql)).toEqual([
      'UPDATE "public".apps AS t SET name = $2 WHERE id = $1',
      'UPDATE "public".apps AS t SET logo = $2 WHERE id = $1',
      'UPDATE "public".orgs AS t SET name = $2 WHERE id = $1',
      'UPDATE "public".orgs AS t SET logo = $2 WHERE id = $1',
    ])
  })

  it('traces executed string templates without rewriting tagged SQL in the same module', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reylo-loader-'))
    try {
      const file = join(dir, 'plans.ts')
      writeFileSync(file, [
        'const sql = Object.assign((parts, ...values) => ({ parts, values }), { raw: (v) => v })',
        'export const wrapped = (query: any) => sql`WITH q AS (${sql.raw(query)}) SELECT * FROM q`',
        'export const first = columns => `SELECT ${columns} FROM apps`',
        'export const second = unknown => `SELECT ${unknown} FROM apps`',
      ].join('\n'))
      const output = execFileSync('bun', ['--eval', `
        import { extractQueries } from './scripts/reylo.ts'
        import { traceBuilders } from './scripts/reylo-trace.ts'
        const file = ${JSON.stringify(file)}
        const sites = []
        extractQueries(file, await Bun.file(file).text(), sites)
        const seen = traceBuilders(sites)
        const fixture = await import(file)
        const wrapped = fixture.wrapped({ parameter: 1 })
        fixture.first('id')
        console.log(JSON.stringify([sites.length, wrapped, [...seen].map(([id, values]) => [id, ...values])]))
      `], { encoding: 'utf8' })
      expect(JSON.parse(output)).toEqual([
        3,
        { parts: ['WITH q AS (', ') SELECT * FROM q'], values: [{ parameter: 1 }] },
        [[1, 'SELECT id FROM apps']],
      ])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['postgres', 'analytics'])('requires each matching %s template to execute', (dialect) => {
    const input = templates('function first() { return `SELECT ${columns} FROM app_log` }\nfunction second() { return `SELECT ${unknown} FROM app_log` }')
    const result = 'SELECT blob1 FROM app_log'
    const fixtures = { 'example.ts': [result] }
    const observed = new Map([[0, new Set([result])]])
    const check = () => coverTemplates(input, dialect === 'postgres' ? fixtures : {}, dialect === 'analytics' ? fixtures : {}, () => [], observed)
    expect(check).toThrow('example.ts:2')
    observed.set(1, new Set(['SELECT invalid FROM app_log']))
    expect(check).toThrow('example.ts:2')
    observed.set(1, new Set([result]))
    expect(check().report).toHaveLength(2)
  })

  it('requires a complete builder case and refuses to borrow one from another file', () => {
    const input = templates('db.query(`SELECT ${fields} FROM apps WHERE id = $1`)')
    const valid = 'SELECT name FROM apps WHERE id = $1'
    const observed = new Map([[0, new Set([valid])]])
    const invalid: Record<string, string[]>[] = [{ 'example.ts': ['SELECT name FROM apps'] }, { 'other.ts': [valid] }]
    for (const builders of invalid)
      expect(() => coverTemplates(input, builders, {}, () => [], observed)).toThrow('Uncovered')
    expect(coverTemplates(input, { 'example.ts': [valid] }, {}, () => [], observed).composed).toBe(1)
  })

  it('checks Analytics Engine separately and never exempts a whole module', () => {
    const input = templates('db.query(`SELECT ${field} FROM app_log`)')
    const analytics = { 'example.ts': ['SELECT blob1 FROM app_log'] }
    expect(coverTemplates(input, {}, analytics, () => [], new Map([[0, new Set(analytics['example.ts'])]]))).toMatchObject({ cloudflare: 1, postgres: 0 })
    expect(() => coverTemplates(templates('db.query(`SELECT ${field} FROM public.apps`)'), {}, analytics, () => [])).toThrow('Uncovered')
    for (const sql of ['SELECT undefined FROM app_log', 'SELECT blob1 FROM public.apps', 'SELECT $1 FROM app_log', 'DELETE FROM app_log'])
      expect(() => validateAnalytics(sql)).toThrow('Analytics Engine')
  })
})
