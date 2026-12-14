import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { buildReyloDenoRuntime, checkConsoleRpcs, checkGeneratedModule, checkSqlModuleCoverage, extractQueries, isNonPostgresSqlModule, QUERY_MODULES, REYLO_DENO_RUNTIME_OUT, runQueryModules, uniqueSlots } from '../scripts/reylo.ts'

describe('Reylo query verification', () => {
  it('bundles reylo/module for Supabase Edge Functions without npm:reylo native engine binaries', () => {
    const denoJson = JSON.parse(readFileSync('supabase/functions/deno.json', 'utf8')) as { imports?: Record<string, string> }
    const imports = denoJson.imports ?? {}
    for (const [specifier, target] of Object.entries(imports)) {
      expect(target, `deno.json import ${specifier} must not pull npm:reylo native binaries`).not.toMatch(/^npm:\/?reylo(?:@|\/|$)/)
    }
    expect(imports['reylo/module']).toBe('./_backend/utils/reylo_module.generated.js')
    expect(imports.reylo).toBe('./_backend/utils/reylo_module.generated.js')
    const committed = readFileSync(REYLO_DENO_RUNTIME_OUT, 'utf8')
    const codeBody = committed.replace(/^(?:\/\/[^\n]*\n)+/, '')
    expect(codeBody).not.toContain('@reylosql/engine')
    expect(committed).toBe(buildReyloDenoRuntime())
  })

  it('excludes non-Postgres D1, Analytics Engine, and Durable Object SQLite modules', () => {
    expect(isNonPostgresSqlModule('cloudflare_workers/plugin/plugin_state_region_do.ts')).toBe(true)
    expect(isNonPostgresSqlModule('cloudflare_workers/translation/index.ts')).toBe(true)
    expect(isNonPostgresSqlModule('supabase/functions/_backend/utils/cloudflare.ts')).toBe(true)
    expect(isNonPostgresSqlModule('supabase/functions/_backend/utils/nativeNotifications.ts')).toBe(true)
    expect(isNonPostgresSqlModule('cloudflare_workers/plugin/index.ts')).toBe(false)
    expect(isNonPostgresSqlModule('supabase/functions/_backend/plugin_runtime/utils/pg.ts')).toBe(false)
  })

  it('verifies every .sql file belongs to a registered native Reylo module', () => {
    expect(() => checkSqlModuleCoverage([
      'supabase/functions/_backend/files/queries/find_ready_bundle_by_path.sql',
      'cloudflare_workers/api/queries/select_org_invitation.sql',
    ], QUERY_MODULES)).not.toThrow()
    expect(() => checkSqlModuleCoverage([
      'supabase/functions/_backend/orphan/unregistered.sql',
    ], QUERY_MODULES)).toThrow('supabase/functions/_backend/orphan/unregistered.sql')
  })

  it('runs query modules concurrently up to the limit and keeps results in module order', async () => {
    const total = QUERY_MODULES.length
    const running: Array<() => void> = []
    const run = runQueryModules(
      module => new Promise<string>(resolve => running.push(() => resolve(module.dir))),
      QUERY_MODULES,
      4,
    )
    for (let finished = 0; finished < total; finished++) {
      await vi.waitFor(() => expect(running).toHaveLength(Math.min(4, total - finished)))
      // Finish the newest first, so completion order differs from module order.
      running.pop()!()
    }
    await expect(run).resolves.toEqual(QUERY_MODULES.map(module => module.dir))
  })

  it('runs every query module and reports all failures in module order', async () => {
    const modules = QUERY_MODULES.slice(0, 5)
    const ran: string[] = []
    const failing = (...dirs: string[]) => runQueryModules(async (module) => {
      ran.push(module.dir)
      // Let later modules fail first.
      await new Promise(resolve => setTimeout(resolve, module === modules[0] ? 5 : 0))
      if (dirs.includes(module.dir))
        throw new Error(module.out + ' is out of date')
    }, modules, 2)

    await expect(failing(modules[1].dir)).rejects.toThrow(modules[1].out + ' is out of date')
    expect(ran).toEqual(modules.map(module => module.dir))
    await expect(failing(modules[3].dir, modules[0].dir)).rejects.toThrow([
      '2 Reylo query modules failed:',
      modules[0].out + ' is out of date',
      modules[3].out + ' is out of date',
    ].join('\n\n'))
  })

  it('shows the first changed line when a generated module drifts', () => {
    const moduleText = "export const findApp = reylo.definePostgresQuery({\n  cardinality: 'maybeOne',\n})\n"
    expect(() => checkGeneratedModule('queries.generated.ts', moduleText, moduleText)).not.toThrow()
    expect(() => checkGeneratedModule('queries.generated.ts', moduleText, moduleText.replace('maybeOne', 'one')))
      .toThrow(/queries\.generated\.ts:2 .*out of date\nCommitted: .*maybeOne.*\nGenerated: .*one/)
    expect(() => checkGeneratedModule('queries.generated.ts', moduleText, moduleText.trimEnd())).toThrow('<end of file>')
  })

  it('ignores volatile Postgres EXPLAIN JSDoc notes when checking generated modules', () => {
    const withNoteA = [
      '/**',
      ' * ```sql',
      ' * SELECT id FROM public.apps',
      ' * ```',
      ' *',
      ' * Postgres reads every row of apikey_global_permissions: no index serves its join.',
      ' */',
      'export const findApp = reylo.definePostgresQuery({})',
      '',
    ].join('\n')
    const withNoteB = withNoteA.replace(
      'apikey_global_permissions: no index serves its join.',
      'role_bindings: no index serves its filter.',
    )
    const withoutNotes = [
      '/**',
      ' * ```sql',
      ' * SELECT id FROM public.apps',
      ' * ```',
      ' */',
      'export const findApp = reylo.definePostgresQuery({})',
      '',
    ].join('\n')
    expect(() => checkGeneratedModule('queries.generated.ts', withNoteA, withNoteB)).not.toThrow()
    expect(() => checkGeneratedModule('queries.generated.ts', withNoteA, withoutNotes)).not.toThrow()
    expect(() => checkGeneratedModule('queries.generated.ts', withNoteA, withNoteB.replace('findApp', 'otherApp')))
      .toThrow(/queries\.generated\.ts:.*out of date/)
  })

  it('refuses mutation of SQL fragments through local aliases', () => {
    for (const mutation of ['col.append', 'alias.append', 'alias["append"]']) {
      const source = 'const col = sql`id`; const alias = col; ' + mutation + '(sql`, name`); db.execute(sql`SELECT ${col} FROM apps`)'
      expect(() => extractQueries('test.ts', source)).toThrow('mutated SQL fragment')
    }
    expect(extractQueries('test.ts', 'headers.append("key", "value")').queries).toEqual([])
  })

  it('inlines empty fragments and keeps unsupported SQL helpers dynamic', () => {
    const source = 'const part = sql.empty(); db.execute(sql`SELECT ${part} id FROM apps`)'
    expect(extractQueries('test.ts', source).queries[0].sql).toBe('SELECT  id FROM apps')
    expect(() => extractQueries('test.ts', source.replace('sql.empty()', 'sql.empty().append(part)'))).toThrow('mutated SQL fragment')
    for (const fragment of ['sql.fromList(parts)', 'sql`id`.mapWith(Number)'])
      expect(extractQueries('test.ts', source.replace('sql.empty()', fragment))).toEqual({ queries: [], dynamic: ['test.ts:1'] })
  })

  it('expands local conditional fragments and keeps mixed bind and fragment choices dynamic', () => {
    const query = 'db.execute(sql`SELECT ${projection} FROM apps`)'
    const source = 'const col = flag ? sql`name` : sql`id`; const projection = (col); ' + query
    expect(extractQueries('test.ts', source).queries.map(q => q.sql)).toEqual(['SELECT name FROM apps', 'SELECT id FROM apps'])
    for (const other of ['runtime', '"id"', 'getColumn()'])
      expect(extractQueries('test.ts', source.replace('sql`id`', other))).toEqual({ queries: [], dynamic: ['test.ts:1'] })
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
    }
  })

  it('keeps partial conditional projections dynamic instead of checking just the known branch', () => {
    for (const choice of ['flag ? "id" : runtime', 'flag ? runtime : "id"']) {
      const query = 'db.query(`SELECT ${' + choice + '} FROM apps`)'
      expect(extractQueries('test.ts', query)).toEqual({ queries: [], dynamic: ['test.ts:1'] })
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
