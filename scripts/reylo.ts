import { buildPlanValidationExpression } from '../supabase/functions/_backend/plugin_runtime/utils/plan_sql.ts'
import type { DynamicTemplate } from './reylo-coverage'
import { analyticsStatements, builderStatements, coverageCases, coverTemplates } from './reylo-coverage'
import type { Node } from 'typescript'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { channelSql, defaultFilter, ownerSql, platformFilter } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateSelects.ts'
import { compileSql, sql as pgSql } from '../supabase/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import ts from 'typescript'
import { versionManifestRowsSql as pluginManifestRows, versionManifestRowsWithSizeSql } from '../supabase/functions/_backend/plugin_runtime/utils/version_manifest_sql.ts'
import { webhookCreatedSelect, webhookPublicSelect } from '../supabase/functions/_backend/public/webhooks/response.ts'
import { deltaFileS3PathSql, deltaSessionJoinSql, versionManifestRowsSql } from '../supabase/functions/_backend/utils/version_manifest_sql.ts'
import { getLocalDbConfig, localDbUrl } from './local-db'

const generated = 'supabase/functions/_backend/reylo.generated.ts'
const pluginGenerated = 'supabase/functions/_backend/plugin_runtime/reylo.generated.ts'
const statement = /^\s*(?:--[^\n]*\n\s*)*(?:select\s+|insert\s+into\s+|update\s+[\w".]+\s+(?:(?:as\s+)?\w+\s+)?set\b|delete\s+from\s+|with\s+(?:recursive\s+)?\w+(?:\s*\([\w,\s"]+\))?\s+as\b)/i

interface Query {
  location: string
  sql: string
  key?: string
  json?: boolean
}


// Let TypeScript resolve lexical bindings, including switch, loop and catch
// scopes. Only bind the current source, without loading dependencies or libs.
const checkers = new WeakMap<ts.SourceFile, ts.TypeChecker>()
function localValue(node: Node): Node | null | undefined {
  if (!ts.isIdentifier(node))
    return
  const source = node.getSourceFile()
  let checker = checkers.get(source)
  if (!checker) {
    const options = { noLib: true, noResolve: true, types: [] }
    const host = ts.createCompilerHost(options)
    host.getSourceFile = file => file === source.fileName ? source : undefined
    checker = ts.createProgram([source.fileName], options, host).getTypeChecker()
    checkers.set(source, checker)
  }
  const symbol = checker.getSymbolAtLocation(node)
  if (!symbol || symbol.flags & ts.SymbolFlags.Alias)
    return
  const declaration = symbol.valueDeclaration
  if (declaration && ts.isParameter(declaration) && ts.isIdentifier(declaration.name))
    return declaration
  if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)
    || !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const)
    || declaration.end > node.pos)
    return null
  return declaration.initializer ?? null
}

function unwrap(node: Node): Node {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))
    node = node.expression
  return node
}

// A mixed conditional cannot be represented as a single bind. Follow aliases
// only to earlier const declarations, so circular initializers cannot recurse.
function sqlFragment(node: Node): boolean {
  node = unwrap(node)
  if (ts.isIdentifier(node)) {
    const value = localValue(node)
    return !!value && sqlFragment(value)
  }
  if (ts.isConditionalExpression(node))
    return sqlFragment(node.whenTrue) || sqlFragment(node.whenFalse)
  if (ts.isTaggedTemplateExpression(node))
    return node.tag.getText() === 'sql'
  if (ts.isCallExpression(node)) {
    const callee = node.expression.getText()
    // Unrecognized SQL helpers must remain dynamic. Only param is a bind.
    return callee !== 'sql.param' && (callee.startsWith('sql.') || callee.startsWith('sql[')
      || (ts.isPropertyAccessExpression(node.expression) && sqlFragment(node.expression.expression)))
  }
  return false
}

// The SQL helper binds template values and composes SQL fragments. Keep both branches
// of conditional fragments. Plain JS interpolation, by contrast, is SQL text.
function variants(node: Node, tagged: boolean, constants: Map<string, string>): string[] {
  node = unwrap(node)
  if (ts.isIdentifier(node)) {
    const local = localValue(node)
    if (tagged && local && sqlFragment(local))
      return variants(local, true, constants)
    if (local && (ts.isStringLiteralLike(local) || ts.isNumericLiteral(local)))
      return [local.text]
    if (local === undefined && constants.has(node.text))
      return [constants.get(node.text)!]
    return []
  }
  if (ts.isNumericLiteral(node))
    return [node.text]
  if (ts.isTaggedTemplateExpression(node) && node.tag.getText() === 'sql')
    return variants(node.template, true, constants)
  if (ts.isConditionalExpression(node)) {
    if (tagged && sqlFragment(node.whenTrue) !== sqlFragment(node.whenFalse))
      return []
    const yes = variants(node.whenTrue, tagged, constants)
    const no = variants(node.whenFalse, tagged, constants)
    return yes.length && no.length ? [...yes, ...no] : []
  }
  if (ts.isCallExpression(node) && node.expression.getText() === 'sql.empty')
    return ['']
  if (ts.isCallExpression(node) && node.expression.getText() === 'sql.raw')
    return variants(node.arguments[0], false, constants)
  if (ts.isCallExpression(node) && node.expression.getText() === 'sql.identifier') {
    const name = node.arguments[0]
    return name && ts.isStringLiteralLike(name) ? ['"' + name.text.replaceAll('"', '""') + '"'] : []
  }
  // One element of a mapped list is enough to check its SQL shape.
  if (ts.isCallExpression(node) && node.expression.getText() === 'sql.join') {
    const list = node.arguments[0]
    if (list && ts.isCallExpression(list) && ts.isPropertyAccessExpression(list.expression) && list.expression.name.text === 'map') {
      const mapper = list.arguments[0]
      if (mapper && ts.isArrowFunction(mapper) && ts.isTaggedTemplateExpression(mapper.body))
        return variants(mapper.body, true, constants)
    }
    return []
  }
  if (!ts.isTemplateExpression(node))
    return ts.isStringLiteralLike(node) ? [node.text] : []

  let parts = [node.head.text]
  for (const { expression, literal: tail } of node.templateSpans) {
    const fragment = !tagged || sqlFragment(expression)
    let values = fragment ? variants(expression, tagged, constants) : ['$1']
    if (ts.isIdentifier(expression) && !tagged && !values.length) {
      // Only the nearest binding may provide finite identifier choices.
      const parameter = localValue(expression)
      if (parameter && ts.isParameter(parameter) && parameter.type && ts.isUnionTypeNode(parameter.type)) {
        const names = parameter.type.types.flatMap(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) ? [t.literal.text] : [])
        if (names.length === parameter.type.types.length)
          values = names
      }
    }
    if (!tagged && ts.isCallExpression(expression) && expression.arguments.length === 2) {
      const [a, b] = expression.arguments
      if (ts.isStringLiteral(a) && ts.isStringLiteral(b)) {
        if (expression.expression.getText() === 'deltaFileS3PathSql')
          values = [deltaFileS3PathSql(a.text, b.text)]
        if (expression.expression.getText() === 'deltaSessionJoinSql')
          values = [deltaSessionJoinSql(a.text, b.text)]
      }
    }
    const local = tagged && localValue(expression)
    if (tagged && expression.getText() === 'rangeList' && node.getSourceFile().fileName.endsWith('/legacy_channel_self.ts'))
      values = ['($1::int, $2::int)']
    if (tagged && expression.getText().startsWith('versionManifestRowsWithSizeSql('))
      values = [compileSql(versionManifestRowsWithSizeSql(1)).sql]
    if (tagged && expression.getText() === 'planExpression' && local && ts.isCallExpression(local) && local.expression.getText() === 'buildPlanValidationExpression') {
      const owner = local.arguments[1].getText() === 'sql`app_versions.owner_org`' ? pgSql`app_versions.owner_org` : pgSql`apps.owner_org`
      values = [compileSql(buildPlanValidationExpression(['mau', 'storage'], owner)).sql]
    }
    if (tagged && expression.getText() === 'platformFilter(platform)')
      values = ['ios', 'android', 'electron'].map(platform => compileSql(platformFilter(platform)).sql)
    if (tagged && expression.getText() === 'defaultFilter(platform, channelName)')
      values = [null, 'test'].map(name => compileSql(defaultFilter('ios', name)).sql)
    if (tagged && expression.getText() === 'channelFilter' && node.getSourceFile().fileName.endsWith('/pg.ts'))
      values = ['id = $1', 'name = $1']
    if (tagged && expression.getText() === 'query' && node.getSourceFile().fileName.endsWith('/plans.ts'))
      return []
    if (!values.length || parts.length * values.length > 128)
      return []
    parts = parts.flatMap(part => values.map(value => part + value + tail.text))
  }
  return parts
}

// Reylo requires a unique slot for each occurrence. Renumber only the analysis
// copy. The original query and its parameter array always go to the driver.
export function uniqueSlots(sql: string) {
  let index = 0
  return sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\$\d+/g,
    token => token.startsWith('$') ? '$' + ++index : token)
}

export function extractQueries(file: string, text: string, templates?: DynamicTemplate[]) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const queries: Query[] = []
  const dynamic: string[] = []
  const constants = new Map<string, string>()
  if (file.includes('/public/webhooks/')) {
    constants.set('webhookPublicSelect', webhookPublicSelect)
    constants.set('webhookCreatedSelect', webhookCreatedSelect)
  }
  function visit(node: Node) {
    // A const binding does not make a builder immutable. Refuse mutation
    // through aliases too, even when it appears after the original template.
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined
      if (key === 'append' && sqlFragment(node.expression)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
        throw new Error('Cannot infer a mutated SQL fragment at ' + file + ':' + line + '. Compose immutable templates instead.')
      }
    }

    if (ts.isTemplateExpression(node) || ts.isStringLiteralLike(node)) {
      const head = ts.isTemplateExpression(node) ? node.head.text : node.text
      const parent = node.parent
      const tag = ts.isTaggedTemplateExpression(parent) ? parent : undefined
      const call = tag?.parent ?? parent
      // Include statements assembled by appending clauses to a local SQL prefix.
      const prefix = !head.trim() && ts.isTemplateExpression(node) ? localValue(node.templateSpans[0].expression) : null
      const startsWithSql = prefix && ts.isStringLiteralLike(prefix) && statement.test(prefix.text)
      const dynamicUpdate = ts.isTemplateExpression(node) && /^\s*update\s+(?:"?public"?\.)?$/i.test(head) && /\bset\s/i.test(node.getText())
      if ((statement.test(head) || startsWithSql || dynamicUpdate) && (!tag || tag.tag.getText() === 'sql')
        && !(ts.isCallExpression(call) && call.expression.getText().match(/(?:\.describe|simpleError|quickError)$/))) {
        const location = file + ':' + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1)
        const resultType = ts.isCallExpression(call) ? call.typeArguments?.[0] : undefined
        const indexed = resultType && ts.isIntersectionTypeNode(resultType) ? resultType.types[0] : resultType
        const key = indexed && ts.isIndexedAccessTypeNode(indexed) && indexed.objectType.getText() === 'ReyloRows'
          && ts.isLiteralTypeNode(indexed.indexType) && ts.isStringLiteral(indexed.indexType.literal)
          ? indexed.indexType.literal.text
          : undefined
        if (ts.isVariableDeclaration(call) && ((file.endsWith('/replication.ts') && call.name.getText() === 'slotsCte')
          || (file.endsWith('/manifest_size.ts') && call.name.getText().startsWith('MANIFEST_SIZE_'))))
          return
        if (file.endsWith('/version_manifest_sql.ts') && head.includes('SELECT delta_file.file_name,'))
          return
        // The complete composed statements are analyzed in pluginQueries below.
        if (file.endsWith('/pluginStateSelects.ts') && ts.isReturnStatement(call))
          return
        const sql = variants(node, !!tag, constants)
        if (!sql.length) {
          if (key)
            throw new Error('Cannot infer a runtime SQL fragment at ' + location)
          dynamic.push(location)
          if (ts.isTemplateExpression(node))
            templates?.push({ node, location })
        }
        for (const query of sql)
          queries.push({ location, key, sql: uniqueSlots(query), json: ts.isCallExpression(call) && /^queryJson(One)?$/.test(call.expression.getText()) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { queries, dynamic }
}

interface Column {
  name: string
  nullable?: boolean
  type: { kind: string, type?: Column['type'], label?: string, values?: { value: unknown }[], element?: Column }
}

// Reylo describes the PostgreSQL types. Keep the standalone driver's actual decoders,
// including strings for int8/numeric and Date for timestamps.
export function pgType({ type, nullable }: Column, json = false): string {
  let result: string
  switch (type.kind) {
    case 'enum': {
      // Even boolean and integer literals arrive as strings in the descriptor.
      const base = type.type && pgType({ name: '', type: type.type }, json)
      result = type.values!.map(({ value }) => {
        if (base === 'boolean')
          return String(value === 'true' || value === true)
        if (base === 'number')
          return Number.isFinite(Number(value)) ? String(Number(value)) : 'number'
        return JSON.stringify(value)
      }).join(' | ')
      break
    }
    case 'text':
    case 'uuid': result = 'string'; break
    case 'float': result = 'number'; break
    case 'decimal': result = json ? 'number' : 'string'; break
    case 'integer': result = type.label === 'int8' && !json ? 'string' : 'number'; break
    case 'boolean': result = 'boolean'; break
    case 'instant':
    case 'datetime': result = json ? 'string' : 'Date'; break
    case 'array': result = 'Array<' + pgType(type.element!, json) + '>'; break
    default: result = 'unknown'
  }
  return nullable && result !== 'unknown' ? result + ' | null' : result
}

// Exercise the actual composed queries, including both manifest implementations.
async function manifestQueries() {
  const api = await import('../supabase/functions/_backend/utils/manifest_size.ts')
  const plugin = await import('../supabase/functions/_backend/plugin_runtime/utils/manifest_size.ts')
  const queries: Record<string, string[]> = {
    'utils/version_manifest_sql.ts': [compileSql(versionManifestRowsSql(1)).sql],
    'plugin_runtime/utils/version_manifest_sql.ts': [pluginManifestRows, versionManifestRowsWithSizeSql].map(build => compileSql(build(1)).sql),
    'utils/manifest_size.ts': [],
    'plugin_runtime/utils/manifest_size.ts': [plugin.buildManifestVersionSizesQuery('com.example.test', [1]).text],
  }
  const file = { file_name: null, file_hash: 'example', download_url: null, version_id: null }
  for (const [path, { buildManifestSizeLookupQuery: build }] of [['utils/manifest_size.ts', api], ['plugin_runtime/utils/manifest_size.ts', plugin]] as const) {
    for (const files of [[file], [{ ...file, version_id: 1 }], [file, { ...file, version_id: 1 }]]) {
      for (const versionId of [1, undefined]) {
        const query = build('com.example.test', '1.0', versionId, files)
        if (query)
          queries[path].push(query.text)
      }
    }
  }
  return queries
}

export function checkConsoleRpcs(names: Iterable<string>, functions: readonly { name: string }[]) {
  const available = new Set(functions.map(fn => fn.name))
  const missing = [...names].filter(name => !available.has(name))
  if (missing.length)
    throw new Error('Missing console RPCs in the migrated catalog: ' + missing.join(', '))
}

// Feed the real console compiler the migrated catalog. Analyze the generated
// SQL only. Never run these requests against user data.
async function consoleQueries(database: string) {
  const { Client } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts')
  const { readConsoleQueryCatalog } = await import('../supabase/functions/_backend/private/console_query_run.ts')
  const { compileConsoleQuery } = await import('../supabase/functions/_backend/private/console_query_sql.ts')
  const { CONSOLE_TABLES, CONSOLE_RPCS } = await import('../supabase/functions/_backend/utils/console_query_allowlist.ts')
  const client = new Client({ connectionString: database })
  await client.connect()
  try {
    const catalog = await readConsoleQueryCatalog(client)
    const queries: Query[] = []
    for (const name of CONSOLE_TABLES) {
      const operations = [{ method: 'select', args: ['*', { count: 'exact' }] }]
      const { text } = compileConsoleQuery(catalog, { kind: 'table', name, args: [], operations })
      queries.push({ location: 'console table ' + name, sql: uniqueSlots(text) })
    }
    const row = { id: '00000000-0000-4000-8000-000000000001', email: 'fixture@example.com' }
    for (const method of ['select', 'insert', 'upsert', 'update', 'delete']) {
      const args: unknown[] = method === 'delete' ? [] : [row, { onConflict: 'id' }]
      for (const options of [null, {}, { count: 'exact' }, { head: true, count: 'exact' }]) {
        const operations = method === 'select' ? [] : [{ method, args }]
        if (options)
          operations.push({ method: 'select', args: ['*', options] })
        if (!operations.length)
          continue
        const { text } = compileConsoleQuery(catalog, { kind: 'table', name: 'users', args: [], operations })
        queries.push({ location: 'console ' + method, sql: uniqueSlots(text) })
      }
    }
    checkConsoleRpcs(CONSOLE_RPCS, catalog.functions)
    for (const fn of catalog.functions) {
      if (!CONSOLE_RPCS.has(fn.name))
        continue
      const args = [Object.fromEntries(fn.argNames.map(key => [key, null]))]
      const { text } = compileConsoleQuery(catalog, { kind: 'rpc', name: fn.name, args, operations: [] })
      queries.push({ location: 'console RPC ' + fn.name, sql: uniqueSlots(text) })
    }
    // No console RPC currently returns SETOF scalar. Exercise that compiler
    // branch with an existing SETOF uuid function, without changing permissions.
    const scalar = { name: 'long_canceled_org_ids', argNames: [], argTypes: [], returnsSet: true, returnsComposite: false, defaultCount: 0 }
    const compiled = compileConsoleQuery({ ...catalog, functions: [scalar] }, { kind: 'rpc', name: scalar.name, args: [{}], operations: [] })
    queries.push({ location: 'scalar set RPC', sql: compiled.text })
    const queues = await client.query<{ queue_name: string }>('SELECT queue_name FROM pgmq.list_queues()')
    const queueNames = queues.rows.map(row => row.queue_name)
    if (!queueNames.length || queueNames.some(name => !/^[a-z0-9_]+$/i.test(name)))
      throw new Error('Expected valid pgmq queue names in the migrated catalog')
    return { queries, queueNames }
  }
  finally {
    await client.end()
  }
}

type Fields = Record<string, string>

// Sort before naming aliases so the order of Reylo's responses cannot affect the file.
export function renderRows(rows: Map<string, Fields>) {
  const keys = [...rows.keys()].sort()
  const counts = new Map<string, number>()
  for (const fields of rows.values()) {
    for (const type of Object.values(fields))
      counts.set(type, (counts.get(type) ?? 0) + 1)
  }

  const aliases = new Map<string, string>()
  const names = new Set<string>()
  function sharedType(key: string, field: string, type: string) {
    if ((counts.get(type) ?? 0) < 2 || !type.startsWith('"') || !type.includes(' | '))
      return type
    const existing = aliases.get(type)
    if (existing)
      return existing
    const words = (key + '_' + field).split(/[^a-z0-9]+/i).filter(Boolean)
    const base = 'Reylo' + words.map(word => word[0].toUpperCase() + word.slice(1)).join('')
    let alias = base
    for (let suffix = 2; names.has(alias); suffix++)
      alias = base + suffix
    names.add(alias)
    aliases.set(type, alias)
    return alias
  }

  const definitions = keys.map((key) => {
    const fields = Object.entries(rows.get(key)!).map(([name, type]) => {
      return '    ' + JSON.stringify(name) + ': ' + sharedType(key, name, type)
    })
    return "  '" + key + "': {\n" + fields.join('\n') + '\n  }'
  })
  return [
    '// Generated by bun run db:generate-queries. Do not edit.',
    ...Array.from(aliases, ([type, alias]) => 'type ' + alias + ' = ' + type),
    'export interface ReyloRows {',
    ...definitions,
    '}', '',
  ].join('\n')
}

export function checkGeneratedTypes(committed: string, generatedTypes: string) {
  if (committed === generatedTypes)
    return
  const before = committed.split('\n')
  const after = generatedTypes.split('\n')
  let index = 0
  while (before[index] === after[index])
    index++
  const key = after.slice(0, index + 1).reverse().find(line => line.startsWith("  '"))
  throw new Error([
    generated + ':' + (index + 1) + ' Reylo types changed' + (key ? ' in ' + key.trim() : ''),
    'Committed: ' + (before[index] ?? '<end of file>'),
    'Generated: ' + (after[index] ?? '<end of file>'),
    'Run bun run db:generate-queries and commit the result.',
  ].join('\n'))
}

function pluginQueries(): Query[] {
  const app = 'com.example.test'
  const lookups: Parameters<typeof channelSql>[1][] = [
    { kind: 'device', deviceId: 'test' },
    { kind: 'id', channelId: 1 },
    ...['ios', 'android', 'electron'].flatMap(platform => ['', 'test'].map(name => ({ kind: 'default' as const, platform, name }))),
  ]
  const plan = buildPlanValidationExpression(['mau', 'storage'], pgSql`apps.owner_org`)
  const statements = [ownerSql(app), ownerSql(app, plan, undefined, false), ownerSql(app, plan, pgSql`NULL`), channelSql(app, { kind: 'snapshot' }, true, true, false)]
  for (const lookup of lookups) {
    for (const metadata of [false, true]) {
      statements.push(channelSql(app, lookup, true, metadata, false))
      for (const manifest of [false, true])
        statements.push(channelSql(app, lookup, false, metadata, manifest))
    }
  }
  return statements.map((statement, index) => ({ location: 'pluginStateSelects:' + index, sql: compileSql(statement).sql }))
}

async function main() {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'supabase/functions', 'cloudflare_workers'], { encoding: 'utf8' })
    .split('\0').filter(file => file.endsWith('.ts') && file !== generated && file !== pluginGenerated && existsSync(file)).sort()
  const queries: Query[] = []
  const templates: DynamicTemplate[] = []
  for (const file of files) {
    // These modules use Analytics Engine, D1 or SQLite, not PostgreSQL.
    if (file.startsWith('cloudflare_workers/translation/') || file.endsWith('/utils/cloudflare.ts') || file.endsWith('/utils/nativeNotifications.ts'))
      continue
    const before = templates.length
    const extracted = extractQueries(file, readFileSync(file, 'utf8'), templates)
    queries.push(...extracted.queries)
    if (extracted.dynamic.length !== templates.length - before)
      throw new Error('Unclassified SQL in ' + file)
  }
  const { traceBuilders } = await import('./reylo-trace')
  const observed = traceBuilders(templates)
  const database = localDbUrl(getLocalDbConfig())
  const { DEPLOY_REPORT_SELECT_SQL, DEPLOY_REPORT_CONSUME_SQL } = await import('../supabase/functions/_backend/utils/deploy_report.ts')
  const { occupiedBuilderSlotsSql } = await import('../supabase/functions/_backend/public/build/concurrency.ts')
  const { buildChannelInsertOrExistingSql } = await import('../supabase/functions/_backend/utils/channel_insert.ts')
  const { buildReplicationQuery } = await import('../supabase/functions/_backend/public/replication.ts')
  for (const mode of ['slots_only', 'wal_stats'] as const)
    queries.push({ location: 'replication ' + mode, sql: compileSql(buildReplicationQuery(mode)).sql })
  const consoleSql = await consoleQueries(database)
  const builders: Record<string, string[]> = {
    ...await builderStatements(),
    'private/console_query_sql.ts': consoleSql.queries.map(q => q.sql),
    ...await manifestQueries(),
    'utils/deploy_report.ts': [DEPLOY_REPORT_SELECT_SQL, DEPLOY_REPORT_CONSUME_SQL],
    'public/build/concurrency.ts': [occupiedBuilderSlotsSql(), occupiedBuilderSlotsSql('example')],
    'utils/channel_insert.ts': [buildChannelInsertOrExistingSql(['app_id', 'name'], ['app', 'test'], 'app', 'test').text],
  }
  queries.push(...pluginQueries())
  for (const [file, statements] of Object.entries(builders)) {
    for (const text of statements) {
      // Only our fixed session fixtures contain a pipeline, with no user input.
      const parts = file === 'private/console_query_run.ts' ? text.split(';\n') : [text]
      for (const part of parts)
        queries.push({ location: file, sql: uniqueSlots(part) })
    }
  }
  const coverage = coverTemplates(templates, builders, await analyticsStatements(), await coverageCases(consoleSql.queueNames), observed)
  for (const { location, sql } of coverage.cases)
    queries.push({ location, sql: uniqueSlots(sql) })
  const dir = mkdtempSync(join(tmpdir(), 'capgo-reylo-'))
  try {
    queries.forEach(({ sql }, index) => writeFileSync(join(dir, index + '.sql'), sql))
    const result = spawnSync('reylo', ['analyze', dir], {
      env: { ...process.env, DATABASE_URL: database },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    if (result.error)
      throw result.error
    if (!result.stdout.trim())
      throw new Error(result.stderr || 'Reylo produced no descriptors')
    const rows = new Map<string, Fields>()
    const seen = new Set<number>()
    for (const line of result.stdout.trim().split('\n').filter(Boolean)) {
      const descriptor = JSON.parse(line)
      const index = Number(basename(descriptor.file, '.sql'))
      const { key, location } = queries[index]
      seen.add(index)
      for (const diagnostic of descriptor.diagnostics ?? []) {
        if (diagnostic.severity !== 'warning')
          console.error(location, diagnostic.message)
      }
      if (!key)
        continue
      if (!descriptor.result?.columns)
        throw new Error('Missing result for ' + key + ' at ' + location)
      const fields = Object.fromEntries(descriptor.result.columns.map((col: Column) => [col.name, pgType(col, queries[index].json)]))
      if (rows.has(key) && JSON.stringify(rows.get(key)) !== JSON.stringify(fields))
        throw new Error('Conflicting Reylo row ' + key + ' at ' + location)
      rows.set(key, fields)
    }
    if (result.status !== 0 || seen.size !== queries.length)
      throw new Error(result.stderr || 'Incomplete Reylo analysis')
    if (process.argv.includes('--verbose'))
      console.log('Dynamic SQL templates:', coverage.report.join('\n'))
    for (const target of [generated, pluginGenerated]) {
      const scoped = new Map([...rows].filter(([key]) => key.startsWith('plugin.') === (target === pluginGenerated)))
      const output = renderRows(scoped)
      if (process.argv.includes('--write'))
        writeFileSync(target, output)
      else
        checkGeneratedTypes(readFileSync(target, 'utf8'), output)
    }
    console.log('Reylo checked', seen.size, 'statements and generated', rows.size, 'row types.', coverage.postgres, 'PostgreSQL templates covered,', coverage.composed, 'via builders,', coverage.cloudflare, 'Analytics Engine templates. Zero uncovered.')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main)
  await main()
