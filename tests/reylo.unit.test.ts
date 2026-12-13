import { describe, expect, it } from 'vitest'
import { checkConsoleRpcs, checkGeneratedTypes, extractQueries, pgType, renderRows, uniqueSlots } from '../scripts/reylo.ts'

describe('Reylo inline PostgreSQL analysis', () => {
  it('refuses mutation of SQL fragments through local aliases', () => {
    for (const mutation of ['col.append', 'alias.append', 'alias["append"]']) {
      const source = 'const col = sql`id`; const alias = col; ' + mutation + '(sql`, name`); db.execute(sql`SELECT ${col} FROM apps`)'
      expect(() => extractQueries('test.ts', source)).toThrow('mutated SQL fragment')
    }
    expect(extractQueries('test.ts', 'headers.append("key", "value")').queries).toEqual([])
  })

  it('inlines empty fragments and keeps unsupported SQL helpers dynamic', () => {
    const source = 'const part = sql.empty(); db.execute<ReyloRows["row"]>(sql`SELECT ${part} id FROM apps`)'
    expect(extractQueries('test.ts', source).queries[0].sql).toBe('SELECT  id FROM apps')
    for (const fragment of ['sql.fromList(parts)', 'sql.empty().append(part)', 'sql`id`.mapWith(Number)'])
      expect(() => extractQueries('test.ts', source.replace('sql.empty()', fragment))).toThrow('Cannot infer')
  })

  it('expands local conditional fragments and rejects mixed bind and fragment choices', () => {
    const query = 'db.execute<ReyloRows["row"]>(sql`SELECT ${projection} FROM apps`)'
    const source = 'const col = flag ? sql`name` : sql`id`; const projection = (col); ' + query
    expect(extractQueries('test.ts', source).queries.map(q => q.sql)).toEqual(['SELECT name FROM apps', 'SELECT id FROM apps'])
    for (const other of ['runtime', '"id"', 'getColumn()'])
      expect(() => extractQueries('test.ts', source.replace('sql`id`', other))).toThrow('Cannot infer')
  })

  it('requires every allowlisted RPC in the catalog even when other names have overloads', () => {
    const catalog = [{ name: 'existing' }, { name: 'existing' }]
    expect(() => checkConsoleRpcs(['existing', 'missing_rpc'], catalog)).toThrow('missing_rpc')
    expect(() => checkConsoleRpcs(['existing'], catalog)).not.toThrow()
  })

  it('does not borrow a parameter union through a nearer runtime binding', () => {
    const query = 'db.query(`SELECT id FROM ${table}`)'
    const outer = "function load(table: 'apps' | 'orgs') { "
    expect(extractQueries('test.ts', outer + query + '}').queries).toHaveLength(2)
    for (const block of ['switch (kind) { default: const table = runtimeName()', '{ const table = runtimeName()', '{ let table = "apps"', 'for (const table of names) {', 'try {} catch (table) {']) {
      const source = outer + block + '; ' + query + ' } }'
      expect(extractQueries('test.ts', source)).toEqual({ queries: [], dynamic: ['test.ts:1'] })
      expect(() => extractQueries('test.ts', source.replace('query(', "query<ReyloRows['app']>("))).toThrow('Cannot infer')
    }
  })

  it('rejects partial conditional projections instead of checking just the known branch', () => {
    for (const choice of ['flag ? "id" : runtime', 'flag ? runtime : "id"']) {
      const query = 'db.query(`SELECT ${' + choice + '} FROM apps`)'
      expect(extractQueries('test.ts', query)).toEqual({ queries: [], dynamic: ['test.ts:1'] })
      expect(() => extractQueries('test.ts', query.replace('query(', "query<ReyloRows['app']>("))).toThrow('Cannot infer')
    }
  })

  it('does not infer an outer constant through a shadowing parameter', () => {
    const source = [
      'const projection = "id"',
      'function load(projection: string) { db.query(`SELECT ${projection} FROM apps`) }',
      'function fixed() { const projection = "name"; db.query(`SELECT ${projection} FROM apps`) }',
    ].join('\n')
    const { queries, dynamic } = extractQueries('test.ts', source)
    expect(dynamic).toEqual(['test.ts:2'])
    expect(queries.map(q => q.sql)).toEqual(['SELECT name FROM apps'])
    expect(() => extractQueries('test.ts', source.replace('db.query(', "db.query<ReyloRows['app']>("))).toThrow('Cannot infer')
  })

  it('uses the underlying driver type for literal results', () => {
    const literal = (kind: string, value: string, label?: string, json = false) => pgType({
      name: 'example', type: { kind: 'enum', type: { kind, label }, values: [{ value }] },
    }, json)
    expect(literal('integer', '1')).toBe('1')
    expect(literal('boolean', 'true')).toBe('true')
    expect(literal('boolean', 'false')).toBe('false')
    expect(literal('text', 'true')).toBe('"true"')
    expect(literal('integer', '1', 'int8')).toBe('"1"')
    expect(literal('integer', '1', 'int8', true)).toBe('1')
  })

  it('distinguishes SQL identifiers, local fragments and ordinary parameters', () => {
    const { queries, dynamic } = extractQueries('test.ts', [
      'function load(name: string) {',
      'const col = sql.identifier("id")',
      'const computed = sql`lower(name)`',
      'sql`SELECT ${col}, ${computed}, ${sql.identifier("some\\"field")}, ${name} FROM apps`',
      'sql`SELECT ${sql.identifier(name)} FROM apps`',
      '}',
    ].join('\n'))
    expect(queries.map(q => q.sql)).toEqual(['SELECT "id", lower(name), "some""field", $1 FROM apps'])
    expect(dynamic).toEqual(['test.ts:5'])
  })

  it('shares repeated enum types without depending on analysis order or losing nullability', () => {
    const status = '"pending" | "active" | "disabled"'
    const rows = new Map<string, Record<string, string>>([
      ['second', { status }],
      ['first', { status, other: status + ' | null' }],
    ])
    const output = renderRows(rows)
    expect(output).toBe(renderRows(new Map([...rows].reverse())))
    expect(output).toContain('type ReyloFirstStatus = ' + status)
    expect(output.match(/"status": ReyloFirstStatus/g)).toHaveLength(2)
    expect(output).toContain('"other": ' + status + ' | null')
  })

  it('shows the first changed row and column when generated types drift', () => {
    const row = "  'example': {\n    id: string\n  }\n"
    expect(() => checkGeneratedTypes(row, row)).not.toThrow()
    expect(() => checkGeneratedTypes(row, row.replace('string', 'number')))
      .toThrow(/generated.ts:2 .*'example'.*\nCommitted: +id: string\nGenerated: +id: number/)
    expect(() => checkGeneratedTypes(row, row.trimEnd())).toThrow('<end of file>')
  })

  it('associates pg and PgExecutor queries with their result types', () => {
    const { queries } = extractQueries('example.ts', [
      "pg.query<ReyloRows['byId']>('SELECT id FROM apps WHERE id = $1 OR owner = $1', [id])",
      "db.execute<ReyloRows['byOrg']>(sql`SELECT id FROM apps WHERE org = ${org} AND id = ${id}`)",
    ].join('\n'))
    expect(queries).toEqual([
      { json: false, location: 'example.ts:1', key: 'byId', sql: 'SELECT id FROM apps WHERE id = $1 OR owner = $2' },
      { json: false, location: 'example.ts:2', key: 'byOrg', sql: 'SELECT id FROM apps WHERE org = $1 AND id = $2' },
    ])
  })

  it('includes recursive CTEs with declared columns and JSON wrapper rows', () => {
    const { queries } = extractQueries('example.ts', "queryJsonOne<ReyloRows['tree']>(pg, 'WITH RECURSIVE tree(id) AS (SELECT 1) SELECT id FROM tree')")
    expect(queries).toMatchObject([{ json: true, key: 'tree' }])
  })

  it('preserves quoted dollars and comments when expanding repeated bindings', () => {
    expect(uniqueSlots(`SELECT '$1', 'it''s $2', "$3", $1 /* $1 */ -- $2
      FROM apps WHERE id = $1`)).toBe(`SELECT '$1', 'it''s $2', "$3", $1 /* $1 */ -- $2
      FROM apps WHERE id = $2`)
  })

  it('checks both branches of a fragment and resolves literal table unions', () => {
    const { queries } = extractQueries('example.ts', [
      "function read(table: 'apps' | 'orgs') { return pg.query(`SELECT id FROM ${table}`) }",
      "db.execute(sql`UPDATE apps SET enabled = ${enabled} ${guard ? sql`WHERE id = ${id}` : sql``}`)",
    ].join('\n'))
    expect(queries.map(q => q.sql.trim())).toEqual([
      'SELECT id FROM apps',
      'SELECT id FROM orgs',
      'UPDATE apps SET enabled = $1 WHERE id = $2',
      'UPDATE apps SET enabled = $1',
    ])
  })

  it('keeps runtime-built SQL visible and does not treat arbitrary fragments as bound values', () => {
    const { queries, dynamic } = extractQueries('example.ts', [
      'pg.query(`SELECT ${columns.join(", ")} FROM apps`)',
      'schema.describe("Select an app")',
      "tx.query('BEGIN')",
    ].join('\n'))
    expect(queries).toEqual([])
    expect(dynamic).toEqual(['example.ts:1'])
  })
})
