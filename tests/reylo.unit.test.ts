import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { buildReyloRuntime, checkConsoleRpcs, checkGeneratedModule, checkSharedBaseGuardrails, checkSqlModuleCoverage, compactGeneratedModule, countReyloDefineCalls, extractQueries, isNonPostgresSqlModule, QUERY_MODULES, REYLO_RUNTIME_OUT, runQueryModules, uniqueSlots } from '../scripts/reylo.ts'
import { listChannelsByApp } from '../backend/functions/_backend/plugin_runtime/queries.generated.ts'
import { count, limit, offset, orderBy, sql, where } from '../backend/functions/_backend/utils/reylo_clauses.ts'
import { sharedExtendProfiles } from '../backend/functions/_backend/utils/shared_queries/extend_profiles.ts'
import { findOrgMemberByEmail, findUserByEmail, getAppOwnerOrg, getOrgCustomerId, getPlanByName, getUserEmailById } from '../backend/functions/_backend/utils/shared_queries/lookups.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

describe('Reylo query verification', () => {
  it('commits a pure-JS reylo/module runtime without the native engine binaries', () => {
    const committed = readFileSync(REYLO_RUNTIME_OUT, 'utf8')
    const codeBody = committed.replace(/^(?:\/\/[^\n]*\n)+/, '')
    expect(codeBody).not.toContain('@reylosql/engine')
    expect(committed).toBe(buildReyloRuntime())
  })

  it('excludes non-Postgres D1, Analytics Engine, and Durable Object SQLite modules', () => {
    expect(isNonPostgresSqlModule('cloudflare_workers/plugin/plugin_state_region_do.ts')).toBe(true)
    expect(isNonPostgresSqlModule('cloudflare_workers/translation/index.ts')).toBe(true)
    expect(isNonPostgresSqlModule('backend/functions/_backend/utils/cloudflare.ts')).toBe(true)
    expect(isNonPostgresSqlModule('backend/functions/_backend/utils/nativeNotifications.ts')).toBe(true)
    expect(isNonPostgresSqlModule('cloudflare_workers/plugin/index.ts')).toBe(false)
    expect(isNonPostgresSqlModule('backend/functions/_backend/plugin_runtime/utils/pg.ts')).toBe(false)
  })

  it('verifies every .sql file belongs to a registered native Reylo module', () => {
    expect(() => checkSqlModuleCoverage([
      'backend/functions/_backend/files/queries/find_ready_bundle_by_path.sql',
      'cloudflare_workers/api/queries/select_org_invitation.sql',
    ], QUERY_MODULES)).not.toThrow()
    expect(() => checkSqlModuleCoverage([
      'backend/functions/_backend/orphan/unregistered.sql',
    ], QUERY_MODULES)).toThrow('backend/functions/_backend/orphan/unregistered.sql')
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

// One query as `reylo generate -g typescript` (0.12) writes it, with a multi-line error type.
const RAW_QUERY = [
  '/**',
  ' * ```sql',
  ' * INSERT INTO public.version_usage (app_id) VALUES (:appId)',
  ' * ```',
  ' *',
  ' * Postgres reads every row of version_usage: no index serves its filter.',
  ' */',
  'export const insertVersionUsage = reylo.definePostgresQuery({',
  '  sql: "INSERT INTO public.version_usage (app_id) VALUES (:appId)\\n",',
  '  cardinality: "none",',
  '  outer: {},',
  '}) as Query<{ appId: string; tag: "a, b" | "c>d" }, never, "none", "postgres", import("reylo").PostgresQueryError<{',
  '  "23502": { column: "app_id"; table: "version_usage" };',
  '}>> & QueryColumns<insertVersionUsage.Row> & {',
  '  readonly source: string;',
  '  readonly "~standard": insertVersionUsage.StandardQuery;',
  '};',
  'export declare namespace insertVersionUsage {',
  '  type Params = { appId: string; tag: "a, b" | "c>d" };',
  '  type Row = never;',
  '  type QueryError = import("reylo").PostgresQueryError<{',
  '    "23502": { column: "app_id"; table: "version_usage" };',
  '  }>;',
  '  interface StandardQuery { readonly query: { readonly columns: readonly [] } }',
  '}',
  '',
].join('\n')

const COMPACT_QUERY = [
  'export const insertVersionUsage = /*#__PURE__*/ reylo.definePostgresQuery({',
  '  sql: "INSERT INTO public.version_usage (app_id) VALUES (:appId)\\n",',
  '  cardinality: "none",',
  '  outer: {},',
  '}) as Query<insertVersionUsage.Params, insertVersionUsage.Row, "none", "postgres", insertVersionUsage.QueryError> & QueryColumns<insertVersionUsage.Row> & {',
  ...RAW_QUERY.split('\n').slice(14),
].join('\n')

describe('compactGeneratedModule', () => {
  const header = '// Written by `reylo generate typescript` from queries.\nimport * as reylo from "reylo/module";\nimport type { Query, QueryColumns } from "reylo";\n\n'

  it('drops the SQL echo, marks definitions pure, and points type arguments at the namespace', () => {
    expect(compactGeneratedModule(header + RAW_QUERY)).toBe(header + COMPACT_QUERY)
    const twice = `${header}${RAW_QUERY}\n${RAW_QUERY.replaceAll('insertVersionUsage', 'insertOther')}`
    expect(compactGeneratedModule(twice)).toBe(`${header}${COMPACT_QUERY}\n${COMPACT_QUERY.replaceAll('insertVersionUsage', 'insertOther')}`)
  })

  it('is idempotent', () => {
    const once = compactGeneratedModule(header + RAW_QUERY)
    expect(compactGeneratedModule(once)).toBe(once)
  })

  const assertAllDefineCallsMarkedPure = (source: string, label: string) => {
    const pureExports = source.match(/^export const \w+ = \/\*#__PURE__\*\/ reylo\.define\w+Query\(/gm)?.length ?? 0
    expect(pureExports, label).toBe(countReyloDefineCalls(source))
    expect(pureExports, label).toBeGreaterThan(0)
  }

  it('ignores reylo.define*Query text inside JSDoc comments and SQL string literals', () => {
    const rawWithMention = RAW_QUERY
      .replace('INSERT INTO public.version_usage', '-- reylo.definePostgresQuery(\n * INSERT INTO public.version_usage')
      .replace('sql: "INSERT INTO', 'sql: "-- reylo.definePostgresQuery(\\nINSERT INTO')
    const compacted = compactGeneratedModule(header + rawWithMention)
    expect(compacted).not.toContain(' * ```sql')
    assertAllDefineCallsMarkedPure(compacted, 'sql mention fixture')
  })

  it('leaves every committed generated module unchanged', () => {
    for (const module of QUERY_MODULES) {
      const committed = readFileSync(module.out, 'utf8')
      expect(compactGeneratedModule(committed), module.out).toBe(committed)
      expect(committed, module.out).not.toContain(' * ```sql')
      assertAllDefineCallsMarkedPure(committed, module.out)
    }
  })

  it('refuses to compact a query whose inline types differ from its namespace', () => {
    expect(() => compactGeneratedModule(header + RAW_QUERY.replace('type Params = { appId: string;', 'type Params = { appId: number;')))
      .toThrow('insertVersionUsage: inline Params type differs from `insertVersionUsage.Params`')
    expect(() => compactGeneratedModule(header + RAW_QUERY.replace('export declare namespace insertVersionUsage', 'export declare namespace other')))
      .toThrow('no `export declare namespace insertVersionUsage`')
    expect(() => compactGeneratedModule(header + RAW_QUERY.replace('}) as Query<', '}) as Other<')))
      .toThrow('no `}) as Query<...>` cast')
    expect(() => compactGeneratedModule(`${header}const hidden = reylo.definePostgresQuery({})\n`))
      .toThrow('found 1 reylo.define*Query calls but 0')
  })
})

describe('Reylo clause runtime', () => {
  it('bundles the clause builders into the lean generated runtime', async () => {
    const runtime = buildReyloRuntime()
    const exported = runtime.slice(runtime.lastIndexOf('export{'))
    for (const name of ['where', 'orderBy', 'limit', 'offset', 'count', 'sql', 'definePostgresQuery', 'drizzlePostgresDriver'])
      expect(exported, name).toMatch(new RegExp(`\\bas ${name}\\b`))
    // `reylo/module` + clauses only: the root `reylo` entry (analyzer, ~1.6 MB) must never be pulled in.
    expect(runtime.length).toBeLessThan(300_000)
    expect(runtime.replace(/^(?:\/\/[^\n]*\n)+/, '')).not.toContain('@reylosql/engine')
    const module = await import('../backend/functions/_backend/utils/reylo_module.generated.js')
    for (const name of ['where', 'orderBy', 'limit', 'offset', 'count', 'sql'] as const)
      expect(typeof module[name], name).toBe('function')
  })

  it('runs extend() with clauses from reylo_clauses.ts', async () => {
    const calls: { text: string, values?: readonly unknown[] }[] = []
    const client = mockPgClient(async (text, values) => {
      calls.push({ text, values })
      return text.includes('count(*)')
        ? { rows: [{ count: 2.5 }] }
        : { rows: [{ id: 1.5, name: 'production', ios: true, android: false, electron: false, public: true }] }
    }) as unknown as Parameters<typeof listChannelsByApp.run>[0]

    const isPublic = sql`${listChannelsByApp.$public} = ${true}`
    const page = listChannelsByApp.extend(where`${isPublic}`, orderBy`${listChannelsByApp.$name} desc`, limit(1), offset(0))
    const rows: listChannelsByApp.Row[] = await page.run(client, { appId: 'com.demo.app' })
    expect(rows).toEqual([{ id: 1.5, name: 'production', ios: true, android: false, electron: false, public: true }])

    const counted = listChannelsByApp.extend(where`${listChannelsByApp.$ios}`, count())
    const total: number = await counted.run(client, { appId: 'com.demo.app' })
    expect(total).toBe(2.5)

    expect(calls).toEqual([
      {
        text: 'select * from (\nSELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n) reylo_query where (reylo_query."public" = $2) order by reylo_query."name" desc limit $3 offset $4',
        values: ['com.demo.app', true, 1, 0],
      },
      {
        text: 'select count(*)::float8 as count from (\nSELECT id::float8 AS id, name, ios, android, electron, public\nFROM public.channels\nWHERE app_id = $1\n) reylo_query where (reylo_query."ios")',
        values: ['com.demo.app'],
      },
    ])
  })
})

describe('shared query bases', () => {
  const dir = 'backend/functions/_backend/utils/shared_queries/'

  it('accepts bare bases, wrappers and writes', () => {
    expect(() => checkSharedBaseGuardrails([
      { file: dir + 'tenancy/apps_ref.sql', sql: 'SELECT id, app_id, owner_org\nFROM public.apps\n' },
      { file: dir + 'tenancy/app_versions_ref.sql', sql: 'SELECT id, name, manifest_count -- never manifest itself\nFROM public.app_versions' },
      { file: dir + 'billing/delete_stripe_info_by_customer_id.sql', sql: 'DELETE FROM public.stripe_info\nWHERE customer_id = :customerId' },
      { file: dir + 'ops/lock_rbac_org.sql', sql: 'SELECT public.lock_rbac_orgs(:orgId::uuid)' },
      { file: 'backend/functions/_backend/utils/queries/x_ref.sql', sql: 'SELECT * FROM public.apps WHERE app_id = :appId LIMIT 1 FOR UPDATE' },
    ])).not.toThrow()
  })

  it('rejects reading app_versions.manifest anywhere under shared_queries (G4)', () => {
    expect(() => checkSharedBaseGuardrails([{ file: dir + 'tenancy/app_versions_ref.sql', sql: 'SELECT id, manifest FROM public.app_versions' }]))
      .toThrow('tenancy/app_versions_ref.sql: shared queries must never read app_versions.manifest or native_packages (G4)')
    expect(() => checkSharedBaseGuardrails([{ file: dir + 'tenancy/app_versions_ref.sql', sql: 'SELECT id, native_packages FROM public.app_versions' }]))
      .toThrow('(G4)')
    for (const text of [
      'SELECT v.id, v.* FROM public.app_versions v',
      'SELECT "v".* FROM public.app_versions v',
      'SELECT DISTINCT * FROM public.app_versions',
      'SELECT ALL * FROM public.app_versions',
      'SELECT DISTINCT ON (v.id) v.* FROM public.app_versions v',
      'SELECT DISTINCT ON (v.id) * FROM public.app_versions v',
      'SELECT (v).* FROM public.app_versions v',
      'SELECT v.id IS DISTINCT FROM 1 AS changed, v.* FROM public.app_versions v',
      'SELECT v.id IS NOT DISTINCT FROM 1 AS same, * FROM public.app_versions v',
    ])
      expect(() => checkSharedBaseGuardrails([{ file: dir + 'ops/versions_list.sql', sql: text }]), text).toThrow('(G4)')
    for (const text of [
      'SELECT app_id, COUNT(*) AS total, 2 * manifest_count AS doubled FROM public.app_versions GROUP BY app_id, manifest_count',
      'SELECT v.id IS DISTINCT FROM 1 AS changed, v.id IS NOT DISTINCT FROM 2 AS same FROM public.app_versions v',
      'SELECT DISTINCT ON (v.id) (1 + 2) * v.manifest_count FROM public.app_versions v',
    ])
      expect(() => checkSharedBaseGuardrails([{ file: dir + 'ops/versions_count.sql', sql: text }]), text).not.toThrow()
    expect(() => checkSharedBaseGuardrails([{ file: dir + 'tenancy/app_versions_full.sql', sql: 'SELECT * FROM public.app_versions' }]))
      .toThrow('(G4)')
    expect(() => checkSharedBaseGuardrails([{ file: dir + 'ops/bundle_manifest.sql', sql: 'SELECT v.manifest FROM public.app_versions v WHERE v.id = :id' }]))
      .toThrow('(G4)')
  })

  it('rejects filters, sorts, pages, row locks and public functions in extendable bases (G1/G3)', () => {
    const cases: [string, string, string][] = [
      ['tenancy/apps_ref.sql', 'SELECT id FROM public.apps WHERE app_id = :appId', 'WHERE'],
      ['billing/orgs_full.sql', 'SELECT * FROM public.orgs ORDER BY created_at', 'ORDER BY'],
      ['billing/orgs_billing.sql', 'SELECT id FROM public.orgs LIMIT 10', 'LIMIT/OFFSET'],
      ['tenancy/apps_ref.sql', 'SELECT id FROM public.apps FETCH FIRST 1 ROW ONLY', 'LIMIT/OFFSET'],
      ['tenancy/apps_full.sql', 'SELECT id FROM public.apps FETCH NEXT 1 ROW ONLY', 'LIMIT/OFFSET'],
      ['tenancy/apps_onboarding.sql', 'SELECT id FROM public.apps FOR UPDATE', 'row lock'],
      ['identity/users_ref.sql', 'SELECT id FROM public.users FOR NO KEY UPDATE', 'row lock'],
      ['ops/webhooks_ref.sql', 'SELECT id, public.is_allowed(org_id) AS ok FROM public.webhooks', 'public.*() function call'],
      ['tenancy/apps_onboarding.sql', 'SELECT "public".f() FROM public.apps', 'public.*() function call'],
      ['tenancy/apps_billing.sql', 'SELECT "public"."f"(id) FROM public.apps', 'public.*() function call'],
    ]
    for (const [file, text, what] of cases)
      expect(() => checkSharedBaseGuardrails([{ file: dir + file, sql: text }]), file).toThrow(what)
  })

  it('keeps large app_versions JSON columns out of appVersionsRef and its bulk device lookups (G4)', () => {
    const base = readFileSync(dir + 'tenancy/app_versions_ref.sql', 'utf8')
    expect(base).not.toMatch(/\bnative_packages\b/)
    expect(base).not.toMatch(/\bmanifest\b/)
    const generated = readFileSync('backend/functions/_backend/utils/shared_queries/tenancy.generated.ts', 'utf8')
    const refStart = generated.indexOf('export const appVersionsRef')
    expect(refStart).toBeGreaterThan(-1)
    const refEnd = generated.indexOf('\nexport const ', refStart + 1)
    const ref = generated.slice(refStart, refEnd === -1 ? undefined : refEnd)
    expect(ref).not.toMatch(/\bnative_packages\b/)
    expect(ref).not.toMatch(/\bmanifest\b/)
    const deviceGet = readFileSync('backend/functions/_backend/public/device/get.ts', 'utf8')
    expect(deviceGet).toMatch(/appVersionsRef\.extend\(\s*where`\$\{appVersionsRef\.\$app_id\} = \$\{body\.app_id\}`,\s*where`\$\{appVersionsRef\.\$name\} = ANY\(/s)
    expect(deviceGet).toMatch(/appVersionsRef\.extend\(\s*where`\$\{appVersionsRef\.\$app_id\} = \$\{body\.app_id\}`,\s*where`\$\{appVersionsRef\.\$id\} = ANY\(/s)
    expect(deviceGet).not.toMatch(/\bnative_packages\b/)
  })

  it('keeps every committed shared .sql file within the guardrails', () => {
    const files = QUERY_MODULES.filter(module => module.dir.startsWith(dir)).flatMap(module =>
      readdirSync(module.dir, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.sql')).map(name => ({ file: module.dir + '/' + name, sql: readFileSync(module.dir + '/' + name, 'utf8') })))
    expect(files.length).toBeGreaterThan(20)
    expect(() => checkSharedBaseGuardrails(files)).not.toThrow()
  })

  it('profiles a wrapped .extend() of every extendable base', () => {
    const profiles = sharedExtendProfiles()
    for (const { location, sql: text } of profiles) {
      expect(location).toMatch(/^utils\/shared_queries\/extend_profiles\.ts /)
      expect(text, location).toMatch(/\) reylo_query/)
      expect(text, location).not.toMatch(/\bmanifest\b/)
    }
    const bases = new Set(profiles.map(({ sql: text }) => /FROM public\.(\w+)\n\) reylo_query/.exec(text)?.[1]))
    for (const table of ['apps', 'app_versions', 'channels', 'devices', 'channel_devices', 'orgs', 'stripe_info', 'plans', 'users', 'roles', 'role_bindings', 'groups', 'group_members', 'sso_providers', 'build_requests', 'webhooks'])
      expect(bases.has(table), table).toBe(true)
    for (const clause of [/ where \(/, / order by /, / limit \$\d+/, / offset \$\d+/, /^select count\(\*\)/])
      expect(profiles.some(({ sql: text }) => clause.test(text)), String(clause)).toBe(true)
  })

  it('runs the lookup helpers with the expected filters', async () => {
    const calls: { text: string, values?: readonly unknown[] }[] = []
    const rows: Record<string, Record<string, unknown>[]> = {
      'public.apps': [{ owner_org: 'org-1' }],
      'public.orgs': [{ customer_id: 'cus_1' }],
      'public.plans': [],
      'public.users': [{ id: 'user-1', email: 'a@example.com' }],
    }
    const client = mockPgClient(async (text, values) => {
      calls.push({ text, values })
      return { rows: Object.entries(rows).find(([table]) => text.includes('FROM ' + table + '\n'))?.[1] ?? [] }
    }) as unknown as Parameters<typeof getAppOwnerOrg>[0]

    await expect(getAppOwnerOrg(client, 'com.demo.app')).resolves.toBe('org-1')
    await expect(getOrgCustomerId(client, 'org-1')).resolves.toBe('cus_1')
    await expect(getPlanByName(client, 'Missing')).resolves.toBeNull()
    await expect(getUserEmailById(client, 'user-1')).resolves.toBe('a@example.com')
    await expect(findUserByEmail(client, 'a@example.com')).resolves.toMatchObject({ id: 'user-1' })
    expect(calls.map(call => [call.text.slice(call.text.indexOf(') reylo_query')), call.values])).toEqual([
      [') reylo_query where (reylo_query."app_id" = $1) limit $2', ['com.demo.app', 1]],
      [') reylo_query where (reylo_query."id" = $1) limit $2', ['org-1', 1]],
      [') reylo_query where (reylo_query."name" = $1) limit $2', ['Missing', 1]],
      [') reylo_query where (reylo_query."id" = $1) limit $2', ['user-1', 1]],
      [') reylo_query where (reylo_query."email" = $1) order by reylo_query."created_at", reylo_query."id" limit $2', ['a@example.com', 10]],
    ])
  })

  it('resolves an email shared by accounts to one of them', async () => {
    const first = '00000000-0000-4000-8000-000000000001'
    const second = '00000000-0000-4000-8000-000000000002'
    const sharedBy = (ids: string[], ssoIds: string[], memberIds: string[] = []) => mockPgClient(async (text: string) => {
      if (text.includes('auth_cf.identities'))
        return { rows: ssoIds.map(id => ({ id })) }
      if (text.includes('public.org_users'))
        return { rows: memberIds.map(id => ({ id })) }
      return { rows: ids.map(id => ({ id, email: 'a@example.com' })) }
    }) as unknown as Parameters<typeof findUserByEmail>[0]
    const find = (...args: Parameters<typeof sharedBy>) => findUserByEmail(sharedBy(...args), 'a@example.com').then(user => user?.id ?? null)
    const findMember = (...args: Parameters<typeof sharedBy>) => findOrgMemberByEmail(sharedBy(...args), 'a@example.com', 'org-1').then(user => user?.id ?? null)

    // The SSO account, else the oldest one.
    await expect(find([first, second], [second])).resolves.toBe(second)
    await expect(find([first, second], [])).resolves.toBe(first)

    // The only member of the org, then the SSO account, else ambiguous.
    await expect(findMember([first, second], [second], [first])).resolves.toBe(first)
    await expect(findMember([first, second], [second], [first, second])).resolves.toBe(second)
    await expect(findMember([first, second], [second], [])).resolves.toBe(second)
    await expect(findMember([first, second], [], [second])).resolves.toBe(second)
    await expect(findMember([first, second], [], [])).resolves.toBeNull()
    await expect(findMember([first, second], [first, second], [])).resolves.toBeNull()
    await expect(findMember([first], [])).resolves.toBe(first)
    await expect(findMember([], [])).resolves.toBeNull()
  })
})
