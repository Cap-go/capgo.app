import type { DynamicTemplate } from '../scripts/reylo-coverage.ts'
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

  it('fails on unrecognized holes even in a file with other covered queries', () => {
    const input = templates('db.query(`SELECT ${columns} FROM apps`)\ndb.query(`SELECT ${unknown}`)')
    const builders = { 'example.ts': ['SELECT id FROM apps'] }
    expect(() => coverTemplates(input, builders, {}, () => [])).toThrow('example.ts:2')
  })

  it('requires a complete builder case and refuses to borrow one from another file', () => {
    const input = templates('db.query(`SELECT ${fields} FROM apps WHERE id = $1`)')
    const valid = 'SELECT name FROM apps WHERE id = $1'
    const invalid: Record<string, string[]>[] = [{ 'example.ts': ['SELECT name FROM apps'] }, { 'other.ts': [valid] }]
    for (const builders of invalid)
      expect(() => coverTemplates(input, builders, {}, () => [])).toThrow('Uncovered')
    expect(coverTemplates(input, { 'example.ts': [valid] }, {}, () => []).composed).toBe(1)
  })

  it('checks Analytics Engine separately and never exempts a whole module', () => {
    const input = templates('db.query(`SELECT ${field} FROM app_log`)')
    const analytics = { 'example.ts': ['SELECT blob1 FROM app_log'] }
    expect(coverTemplates(input, {}, analytics, () => [])).toMatchObject({ cloudflare: 1, postgres: 0 })
    expect(() => coverTemplates(templates('db.query(`SELECT ${field} FROM public.apps`)'), {}, analytics, () => [])).toThrow('Uncovered')
    for (const sql of ['SELECT undefined FROM app_log', 'SELECT blob1 FROM public.apps', 'SELECT $1 FROM app_log', 'DELETE FROM app_log'])
      expect(() => validateAnalytics(sql)).toThrow('Analytics Engine')
  })
})
