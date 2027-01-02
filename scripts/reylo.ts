import { buildPlanValidationExpression } from '../backend/functions/_backend/plugin_runtime/utils/plan_sql.ts'
import type { DynamicTemplate } from './reylo-coverage'
import { analyticsStatements, builderStatements, coverageCases, coverTemplates } from './reylo-coverage'
import type { Node } from 'typescript'
import { buildSync } from 'esbuild'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { mapWithConcurrency } from '../backend/functions/_backend/utils/concurrency.ts'
import { channelSql, defaultFilter, ownerSql, platformFilter } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSelects.ts'
import { compileSql, sql as pgSql } from '../backend/functions/_backend/plugin_runtime/utils/pg_sql.ts'
import ts from 'typescript'
import { versionManifestRowsSql as pluginManifestRows, versionManifestRowsWithSizeSql } from '../backend/functions/_backend/plugin_runtime/utils/version_manifest_sql.ts'
import { webhookCreatedSelect, webhookPublicSelect } from '../backend/functions/_backend/public/webhooks/response.ts'
import { deltaFileS3PathSql, deltaSessionJoinSql, versionManifestRowsSql } from '../backend/functions/_backend/utils/version_manifest_sql.ts'
import { getLocalDbConfig, localDbUrl } from './local-db'
import { REYLO_RUNTIME_ENTRY } from './reylo-runtime-entry'

export interface QueryModule {
  readonly dir: string
  readonly out: string
}

/**
 * Native Reylo `.sql` query directories and their `reylo generate -g typescript` outputs (compacted by `compactGeneratedModule`).
 * Split per worker / domain so Cloudflare Workers only bundle the queries they import.
 */
export const QUERY_MODULES: readonly QueryModule[] = [
  { dir: 'cloudflare_workers/api/queries', out: 'cloudflare_workers/api/queries.generated.ts' },
  { dir: 'cloudflare_workers/terminal/queries', out: 'cloudflare_workers/terminal/queries.generated.ts' },
  { dir: 'backend/functions/_backend/files/queries', out: 'backend/functions/_backend/files/queries.generated.ts' },
  { dir: 'backend/functions/_backend/mcp/queries', out: 'backend/functions/_backend/mcp/queries.generated.ts' },
  { dir: 'backend/functions/_backend/plugin_runtime/queries', out: 'backend/functions/_backend/plugin_runtime/queries.generated.ts' },
  { dir: 'backend/functions/_backend/plugin_runtime/notification_queries', out: 'backend/functions/_backend/plugin_runtime/notification_queries.generated.ts' },
  { dir: 'backend/functions/_backend/triggers/queries', out: 'backend/functions/_backend/triggers/queries.generated.ts' },
  { dir: 'backend/functions/_backend/private/auth_queries', out: 'backend/functions/_backend/private/auth_queries.generated.ts' },
  { dir: 'backend/functions/_backend/private/queries', out: 'backend/functions/_backend/private/queries.generated.ts' },
  { dir: 'backend/functions/_backend/public/app_queries', out: 'backend/functions/_backend/public/app_queries.generated.ts' },
  { dir: 'backend/functions/_backend/public/queries', out: 'backend/functions/_backend/public/queries.generated.ts' },
  { dir: 'backend/functions/_backend/utils/billing_queries', out: 'backend/functions/_backend/utils/billing_queries.generated.ts' },
  { dir: 'backend/functions/_backend/utils/queries', out: 'backend/functions/_backend/utils/queries.generated.ts' },
  // Shared cross-module bases (lean `SELECT <cols> FROM public.<table>`, extended per call site with
  // `.extend(where/orderBy/limit/count)`) and exact-duplicate wrappers. See checkSharedBaseGuardrails.
  { dir: 'backend/functions/_backend/utils/shared_queries/tenancy', out: 'backend/functions/_backend/utils/shared_queries/tenancy.generated.ts' },
  { dir: 'backend/functions/_backend/utils/shared_queries/billing', out: 'backend/functions/_backend/utils/shared_queries/billing.generated.ts' },
  { dir: 'backend/functions/_backend/utils/shared_queries/identity', out: 'backend/functions/_backend/utils/shared_queries/identity.generated.ts' },
  { dir: 'backend/functions/_backend/utils/shared_queries/ops', out: 'backend/functions/_backend/utils/shared_queries/ops.generated.ts' },
] as const

const GENERATED_FILES = new Set(QUERY_MODULES.map(module => module.out))

// Minimal inline static SQL exceptions that stay in TypeScript (exported SQL constants
// shared with tests/builders, and the session-level advisory lock heartbeat).
const ALLOWED_INLINE_STATIC_FILES = new Set([
  'backend/functions/_backend/public/replication.ts',
  'backend/functions/_backend/triggers/cron_stat_app.ts',
  'backend/functions/_backend/utils/deploy_report.ts',
  'backend/functions/_backend/utils/stripe_trial_plan.ts',
])

const statement = /^\s*(?:--[^\n]*\n\s*)*(?:select\s+|insert\s+into\s+|update\s+[\w".]+\s+(?:(?:as\s+)?\w+\s+)?set\b|delete\s+from\s+|with\s+(?:recursive\s+)?\w+(?:\s*\([\w,\s"]+\))?\s+as\b)/i

interface Query {
  location: string
  sql: string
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
    if (!values.length || parts.length * values.length > 128)
      return []
    parts = parts.flatMap(part => values.map(value => part + value + tail.text))
  }
  return parts
}

// Reylo requires a unique slot for each occurrence. Renumber only the analysis
// copy for dynamic templates. Static queries live in .sql files using named params.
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
          dynamic.push(location)
          if (ts.isTemplateExpression(node))
            templates?.push({ node, location })
        }
        for (const query of sql)
          queries.push({ location, sql: uniqueSlots(query) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { queries, dynamic }
}

// Exercise the actual composed queries, including both manifest implementations.
async function manifestQueries() {
  const api = await import('../backend/functions/_backend/utils/manifest_size.ts')
  const plugin = await import('../backend/functions/_backend/plugin_runtime/utils/manifest_size.ts')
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

export function isNonPostgresSqlModule(file: string): boolean {
  // These modules use Analytics Engine, D1, or Durable Object SQLite, not PostgreSQL.
  return (
    file.startsWith('cloudflare_workers/translation/')
    || file === 'cloudflare_workers/plugin/plugin_state_region_do.ts'
    || file.endsWith('/utils/cloudflare.ts')
    || file.endsWith('/utils/nativeNotifications.ts')
  )
}

export function checkSqlModuleCoverage(sqlFiles: readonly string[], modules: readonly QueryModule[] = QUERY_MODULES) {
  const uncovered = sqlFiles.filter(file => !modules.some(module => file.startsWith(module.dir + '/')))
  if (uncovered.length) {
    throw new Error(
      'SQL files outside registered QUERY_MODULES in scripts/reylo.ts:\n'
      + uncovered.join('\n'),
    )
  }
}

export const SHARED_QUERIES_DIR = 'backend/functions/_backend/utils/shared_queries/'

/** Shared bases call sites narrow with `.extend()`: they must leave filtering, sorting, paging and locking to it. */
const EXTENDABLE_BASE = /_(?:ref|full|billing|onboarding)\.sql$/

/**
 * Detects a wildcard projection (`*`, `v.*`, `"v".*`, `(v).*`, `SELECT ALL *`, `SELECT DISTINCT ON (...) *`)
 * inside any `SELECT ... FROM` target list, without matching `COUNT(*)` or multiplication (`2 * id`).
 */
function hasWildcardProjection(text: string): boolean {
  const tokens = text.match(/"(?:""|[^"])*"|\b[a-z_]\w*\b|\d+(?:\.\d+)?|[(),.*+\-/]/gi) ?? []
  let depth = 0
  const selectStack: { depth: number, distinctOnState: 'idle' | 'in_paren' | 'closed' }[] = []

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const lower = token.toLowerCase()
    const top = selectStack[selectStack.length - 1]

    if (token === '(') {
      if (top && depth === top.depth && top.distinctOnState === 'closed')
        top.distinctOnState = 'idle'
      depth += 1
      continue
    }
    if (token === ')') {
      depth = Math.max(0, depth - 1)
      while (selectStack.length && selectStack[selectStack.length - 1].depth > depth)
        selectStack.pop()
      const currentTop = selectStack[selectStack.length - 1]
      if (currentTop && depth === currentTop.depth && currentTop.distinctOnState === 'in_paren')
        currentTop.distinctOnState = 'closed'
      continue
    }
    if (lower === 'select') {
      selectStack.push({ depth, distinctOnState: 'idle' })
      continue
    }
    if (!top || depth !== top.depth)
      continue
    if (lower === 'from' && tokens[i - 1]?.toLowerCase() === 'distinct') {
      top.distinctOnState = 'idle'
      continue
    }
    if (lower === 'from' || lower === 'into' || lower === 'where' || lower === 'union' || lower === 'intersect' || lower === 'except') {
      selectStack.pop()
      continue
    }
    if (lower === 'on' && tokens[i - 1]?.toLowerCase() === 'distinct') {
      top.distinctOnState = 'in_paren'
      continue
    }
    if (token === '*') {
      const prev = tokens[i - 1]?.toLowerCase()
      if (prev === '.' || prev === ',' || prev === 'select' || prev === 'all' || prev === 'distinct' || (prev === ')' && top.distinctOnState === 'closed'))
        return true
    }
    top.distinctOnState = 'idle'
  }
  return false
}

/**
 * Static guardrails of the shared query modules (`utils/shared_queries/`):
 * - G4: no statement reads `app_versions.manifest` or `app_versions.native_packages` (large JSON arrays), nor a
 *   wildcard (`*`, `v.*`, `"v".*`) projection of `app_versions`: bulk lookups would fetch and decode them on every row.
 * - G1/G3: an extendable base (`*_ref.sql`, `*_full.sql`, `*_billing.sql`, `*_onboarding.sql`) is a bare
 *   `SELECT <cols> FROM public.<table>`: no `WHERE`, `ORDER BY`, `LIMIT`/`OFFSET`, row lock, or `public.*(...)` call
 *   (which may be volatile and would stop Postgres from flattening `.extend()`'s wrapper onto the table's indexes).
 * Throws with every violation, one per line.
 */
export function checkSharedBaseGuardrails(files: readonly { file: string, sql: string }[]) {
  const violations: string[] = []
  for (const { file, sql } of files) {
    if (!file.startsWith(SHARED_QUERIES_DIR) || !file.endsWith('.sql'))
      continue
    const text = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:''|[^'])*'/g, "''")
    if (/\bapp_versions\b/i.test(text) && (/\b(?:manifest|native_packages)\b/i.test(text) || hasWildcardProjection(text)))
      violations.push(file + ': shared queries must never read app_versions.manifest or native_packages (G4)')
    if (!EXTENDABLE_BASE.test(file))
      continue
    const rules: [RegExp, string][] = [
      [/\bwhere\b/i, 'WHERE'],
      [/\border\s+by\b/i, 'ORDER BY'],
      [/\b(?:limit|offset|fetch\s+(?:first|next))\b/i, 'LIMIT/OFFSET'],
      [/\bfor\s+(?:no\s+key\s+)?(?:update|share|key\s+share)\b/i, 'a row lock (FOR UPDATE/SHARE)'],
      [/(?:"public"|\bpublic)\s*\.\s*"?\w+"?\s*\(/i, 'a public.*() function call'],
    ]
    for (const [pattern, what] of rules) {
      if (pattern.test(text))
        violations.push(file + ': extendable shared base must not contain ' + what + ' (narrow it with .extend() at the call site)')
    }
  }
  if (violations.length)
    throw new Error('Shared query guardrails failed:\n' + violations.join('\n'))
}

export function stripReyloExplainNotes(text: string): string {
  // Reylo embeds advisory `EXPLAIN` sequential-scan notes in JSDoc comments.
  // On empty/seeded databases, Postgres planner tie-breakers and background
  // autovacuum ANALYZE can vary which scan note appears without changing any
  // generated SQL, parameters, row types, or error types.
  return text.replace(/(?:\n \*)*\n \* Postgres reads every row of [^\n]*/g, '')
}

export function checkGeneratedModule(path: string, committed: string, generated: string) {
  const normalizedCommitted = stripReyloExplainNotes(committed)
  const normalizedGenerated = stripReyloExplainNotes(generated)
  if (normalizedCommitted === normalizedGenerated)
    return
  const before = normalizedCommitted.split('\n')
  const after = normalizedGenerated.split('\n')
  let index = 0
  while (before[index] === after[index])
    index++
  throw new Error([
    path + ':' + (index + 1) + ' native Reylo generated module is out of date',
    'Committed: ' + (before[index] ?? '<end of file>'),
    'Generated: ' + (after[index] ?? '<end of file>'),
    'Run bun run db:generate-queries and commit the result.',
  ].join('\n'))
}

// Feed the real console compiler the migrated catalog. Analyze the generated
// SQL only. Never run these requests against user data.
async function consoleQueries(database: string) {
  const { Client } = await import('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts')
  const { readConsoleQueryCatalog } = await import('../backend/functions/_backend/private/console_query_run.ts')
  const { compileConsoleQuery } = await import('../backend/functions/_backend/private/console_query_sql.ts')
  const { CONSOLE_TABLES, CONSOLE_RPCS } = await import('../backend/functions/_backend/utils/console_query_allowlist.ts')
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

// Each Reylo process has its own Postgres connection and writes `reylo/.cache` entries
// atomically (unique temp file + rename), so separate processes can share the cache.
// In-process `generate()` calls would share one Session and its single connection instead.
const REYLO_CONCURRENCY = 4

/**
 * Run `task` for every module, at most `concurrency` at a time. Results keep module order, and
 * every module runs even if another fails, so one run reports all failures in a stable order.
 */
export async function runQueryModules<T>(
  task: (module: QueryModule) => Promise<T>,
  modules: readonly QueryModule[] = QUERY_MODULES,
  concurrency = REYLO_CONCURRENCY,
): Promise<T[]> {
  const settled = await mapWithConcurrency(modules, concurrency, async (module) => {
    const [outcome] = await Promise.allSettled([task(module)])
    return outcome
  })
  const errors = settled.flatMap(outcome => outcome.status === 'rejected' ? [outcome.reason] : [])
  if (errors.length === 1)
    throw errors[0]
  if (errors.length) {
    const messages = errors.map(error => error instanceof Error ? error.message : String(error))
    throw new AggregateError(errors, `${errors.length} Reylo query modules failed:\n\n${messages.join('\n\n')}`)
  }
  return settled.flatMap(outcome => outcome.status === 'fulfilled' ? [outcome.value] : [])
}

function runReylo(args: string[], database: string) {
  return new Promise<{ ok: boolean, stdout: string, stderr: string }>((resolve, reject) => {
    execFile('./node_modules/.bin/reylo', args, {
      env: { ...process.env, DATABASE_URL: database },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      // A numeric code is Reylo's own exit status. Anything else (missing binary, signal,
      // output over maxBuffer) means Reylo did not finish.
      if (error && typeof error.code !== 'number')
        reject(error)
      else
        resolve({ ok: !error, stdout, stderr })
    })
  })
}

async function runReyloGenerate(dir: string, out: string, database: string) {
  const result = await runReylo(['generate', '-g', 'typescript', dir, '--out', out], database)
  if (!result.ok)
    throw new Error(`reylo generate -g typescript ${dir} failed:\n${result.stderr || result.stdout}`)
}

export const REYLO_RUNTIME_OUT = 'backend/functions/_backend/utils/reylo_module.generated.js'

export function buildReyloRuntime(): string {
  const result = buildSync({
    stdin: { contents: REYLO_RUNTIME_ENTRY, resolveDir: process.cwd(), sourcefile: 'reylo-runtime-entry.js', loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    minify: true,
    target: 'es2022',
    write: false,
    banner: {
      js: '// @ts-nocheck\n// Generated from reylo/module and the reylo clause builders by `bun run db:generate-queries` for `reylo_clauses.ts` (avoids bundling 43MB @reylosql/engine-* native binaries). Never edit by hand.',
    },
  })
  const output = result.outputFiles?.[0]?.text
  if (!output)
    throw new Error('esbuild produced no output while bundling reylo/module and reylo clauses')
  return output
}

/**
 * Scans a TypeScript type expression from `start` and returns the index of the first
 * top-level character in `stops` (outside brackets, strings and comments), or -1.
 */
function scanType(text: string, start: number, stops: string): number {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === '\'' || char === '`') {
      i++
      while (i < text.length && text[i] !== char)
        i += text[i] === '\\' ? 2 : 1
      continue
    }
    if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 1
      continue
    }
    if (char === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end
      continue
    }
    if (char === '>' && text[i - 1] === '=')
      continue // `=>` of a function type
    if (depth === 0 && stops.includes(char))
      return i
    if (char === '<' || char === '{' || char === '(' || char === '[')
      depth++
    else if (char === '>' || char === '}' || char === ')' || char === ']')
      depth--
    if (depth < 0)
      return -1
  }
  return -1
}

/** Collapses whitespace outside string literals, so two renderings of one type compare equal. */
function normalizeType(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"' || char === '\'' || char === '`') {
      let end = i + 1
      while (end < text.length && text[end] !== char)
        end += text[end] === '\\' ? 2 : 1
      out += text.slice(i, end + 1)
      i = end
    }
    else if (/\s/.test(char)) {
      while (i + 1 < text.length && /\s/.test(text[i + 1]))
        i++
      out += ' '
    }
    else {
      out += char
    }
  }
  return out.trim()
}

const QUERY_EXPORT = /^export const ([A-Za-z_$][\w$]*) = (?:\/\*#__PURE__\*\/ )?reylo\.define(\w+)Query\(/gm
const SQL_ECHO_DOC = /\/\*\*\n(?: \*[^\n]*\n)*? \* ```sql\n(?: \*(?: [^\n]*)?\n)*? \*\/\n$/
const NAMESPACE_MEMBERS = ['Params', 'Row', 'QueryError'] as const

/**
 * Shrinks a `reylo generate -g typescript` module without changing any exported value or type:
 * drops the JSDoc echo of each statement's SQL (the `.sql` file and the `sql` field already hold
 * it), marks each `reylo.define*Query(...)` call pure so bundlers drop unused queries, and points
 * the `Params`, `Row` and `QueryError` arguments of each `as Query<...>` at the identical members
 * of the query's own `export declare namespace`. Idempotent. Throws on any query it cannot read
 * or whose inline and namespace types differ, rather than emit a different type.
 */
export function compactGeneratedModule(source: string): string {
  const exports = [...source.matchAll(QUERY_EXPORT)]
  let out = ''
  let cursor = 0
  for (const match of exports) {
    const name = match[1]
    const start = match.index
    const fail = (reason: string): never => {
      throw new Error(`compactGeneratedModule: cannot compact Reylo query ${name}: ${reason}`)
    }
    // 1. Drop the SQL echo doc comment right above the export.
    let head = source.slice(cursor, start)
    head = head.replace(SQL_ECHO_DOC, '')
    out += head

    // 2. Locate `}) as Query<...>` closing this definition.
    const castAt = source.indexOf('\n}) as Query<', start)
    const nextExport = source.indexOf('\nexport const ', start + 1)
    if (castAt < 0 || (nextExport >= 0 && castAt > nextExport))
      fail('no `}) as Query<...>` cast')
    const argsStart = castAt + '\n}) as Query<'.length
    const args: { start: number, end: number }[] = []
    let argStart = argsStart
    for (;;) {
      const stop = scanType(source, argStart, ',>')
      if (stop < 0)
        fail('unterminated `Query<...>` type arguments')
      args.push({ start: argStart, end: stop })
      if (source[stop] === '>')
        break
      argStart = stop + 1
    }
    if (args.length !== 5)
      fail(`expected 5 \`Query<...>\` type arguments, found ${args.length}`)

    // 3. Read the namespace members those arguments duplicate.
    const namespaceHeader = `\nexport declare namespace ${name} {\n`
    const namespaceAt = source.indexOf(namespaceHeader, args[4].end)
    if (namespaceAt < 0 || (nextExport >= 0 && namespaceAt > nextExport))
      fail(`no \`export declare namespace ${name}\``)
    const namespaceEnd = scanType(source, namespaceAt + namespaceHeader.length, '}')
    if (namespaceEnd < 0)
      fail('unterminated namespace')
    const members = new Map<string, string>()
    const memberPattern = /^ {2}type (\w+) = /gm
    memberPattern.lastIndex = namespaceAt + namespaceHeader.length
    for (let member = memberPattern.exec(source); member && member.index < namespaceEnd; member = memberPattern.exec(source)) {
      const valueStart = member.index + member[0].length
      const valueEnd = scanType(source, valueStart, ';')
      if (valueEnd < 0 || valueEnd > namespaceEnd)
        fail(`unterminated namespace member ${member[1]}`)
      members.set(member[1], source.slice(valueStart, valueEnd))
    }

    // 4. Rewrite the definition with each duplicated argument as a namespace reference.
    const call = match[0].replace(/^(export const \w[\w$]* = )(?:\/\*#__PURE__\*\/ )?/, '$1/*#__PURE__*/ ')
    out += call + source.slice(start + match[0].length, argsStart)
    const replaced = [0, 1, 4].map((argIndex, i) => {
      const member = NAMESPACE_MEMBERS[i]
      const reference = `${name}.${member}`
      const inline = source.slice(args[argIndex].start, args[argIndex].end)
      if (normalizeType(inline) === reference)
        return reference
      const declared = members.get(member)
      if (declared === undefined)
        fail(`namespace has no \`${member}\``)
      if (normalizeType(inline) !== normalizeType(declared!))
        fail(`inline ${member} type differs from \`${reference}\``)
      return reference
    })
    out += [
      replaced[0],
      replaced[1],
      ...args.slice(2, 4).map(arg => source.slice(arg.start, arg.end).trim()),
      replaced[2],
    ].join(', ')
    cursor = args[4].end
  }
  out += source.slice(cursor)
  const defines = countReyloDefineCalls(source)
  if (defines !== exports.length)
    throw new Error(`compactGeneratedModule: found ${defines} reylo.define*Query calls but ${exports.length} \`export const\` queries`)
  return out
}

export function countReyloDefineCalls(source: string): number {
  const sf = ts.createSourceFile('generated.ts', source, ts.ScriptTarget.Latest, false)
  let count = 0
  const visit = (node: Node) => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === 'reylo'
      && /^define\w+Query$/.test(node.expression.name.text)
    ) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

async function assertCleanReyloDatabase(database: string) {
  const { Client } = await import('../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts')
  const client = new Client({ connectionString: database })
  await client.connect()
  try {
    const result = await client.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace WHERE nspname = 'test_overrides'`,
    )
    if (result.rows.length > 0) {
      throw new Error(
        'Local Postgres has the pgTAP `test_overrides` schema installed (from `bun run db:test`), '
        + 'which shadows pg_catalog.now() and changes Reylo query analysis. '
        + 'Run against a clean provisioned DB (`bun run db:down && bun run db:up && bun run db:provision`).',
      )
    }
  }
  finally {
    await client.end()
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/**
 * Checks that already passed against the same schema and Reylo version. Opt-in through
 * REYLO_VERIFIED_KEY (a hash of every schema input), which CI sets for its fresh database.
 */
function verifiedChecks(key: string | undefined) {
  const path = `reylo/.cache/verified-${key}.json`
  const previous = new Set<string>(key && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [])
  const current = new Set<string>()
  return {
    has: (input: string) => {
      const id = sha256(input)
      current.add(id)
      return previous.has(id)
    },
    save: () => {
      if (!key)
        return
      mkdirSync(dirname(path), { recursive: true })
      for (const file of readdirSync(dirname(path)).filter(file => file.startsWith('verified-')))
        rmSync(join(dirname(path), file), { force: true })
      writeFileSync(path, JSON.stringify([...current]))
    },
  }
}

async function main() {
  const writeMode = process.argv.includes('--write')
  const lintMode = process.argv.includes('--lint')
  const database = localDbUrl(getLocalDbConfig())
  await assertCleanReyloDatabase(database)
  const verified = verifiedChecks(writeMode || lintMode ? undefined : process.env.REYLO_VERIFIED_KEY)

  const trackedSqlFiles = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'backend/functions/_backend', 'cloudflare_workers'], { encoding: 'utf8' })
    .split('\0').filter(file =>
      file.endsWith('.sql')
      && !file.startsWith('cloudflare_workers/migrations_moved/')
      && !file.startsWith('cloudflare_workers/translation/')
      && existsSync(file),
    ).sort()
  checkSqlModuleCoverage(trackedSqlFiles)
  checkSharedBaseGuardrails(trackedSqlFiles.filter(file => file.startsWith(SHARED_QUERIES_DIR)).map(file => ({ file, sql: readFileSync(file, 'utf8') })))

  // 1. Native Reylo codegen / drift check for every `.sql` query module.
  // Place each temporary output next to its target file so Reylo's header relative path
  // and `.reylo.yaml` / `package.json` driver resolution match byte-for-byte, and never
  // overwrite `module.out` if generation or compaction fails.
  const sqlHash = sha256(JSON.stringify(trackedSqlFiles.map(file => [file, readFileSync(file, 'utf8')])))
  await runQueryModules(async (module) => {
    if (existsSync(module.out) && verified.has(JSON.stringify([module, sqlHash, readFileSync(module.out, 'utf8')])))
      return
    const tempOut = join(dirname(module.out), `.reylo-${writeMode ? 'write' : 'check'}.${process.pid}.${basename(module.out)}`)
    try {
      await runReyloGenerate(module.dir, tempOut, database)
      const expected = compactGeneratedModule(readFileSync(tempOut, 'utf8'))
      if (writeMode) {
        writeFileSync(tempOut, expected)
        renameSync(tempOut, module.out)
        return
      }
      if (!existsSync(module.out))
        throw new Error(`Missing generated Reylo module ${module.out}. Run bun run db:generate-queries.`)
      checkGeneratedModule(module.out, readFileSync(module.out, 'utf8'), expected)
    }
    finally {
      rmSync(tempOut, { force: true })
    }
  })
  if (writeMode) {
    writeFileSync(REYLO_RUNTIME_OUT, buildReyloRuntime())
  }
  else {
    if (!existsSync(REYLO_RUNTIME_OUT))
      throw new Error(`Missing generated Reylo runtime ${REYLO_RUNTIME_OUT}. Run bun run db:generate-queries.`)
    const expectedRuntime = buildReyloRuntime()
    const committedRuntime = readFileSync(REYLO_RUNTIME_OUT, 'utf8')
    if (committedRuntime !== expectedRuntime)
      throw new Error(`${REYLO_RUNTIME_OUT} is out of date with reylo/module and reylo clauses. Run bun run db:generate-queries and commit the result.`)
  }
  if (lintMode) {
    const reports = await runQueryModules(async module => ({ module, ...await runReylo(['lint', module.dir], database) }))
    for (const { module, stdout, stderr } of reports) {
      console.log(`=== reylo lint ${module.dir} ===`)
      process.stdout.write(stdout)
      process.stderr.write(stderr)
    }
  }

  // 2. Ensure no untracked inline static PostgreSQL queries creep back in, and validate dynamic builders.
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'backend/functions', 'cloudflare_workers'], { encoding: 'utf8' })
    .split('\0').filter(file => file.endsWith('.ts') && !GENERATED_FILES.has(file) && existsSync(file)).sort()
  const queries: Query[] = []
  const templates: DynamicTemplate[] = []
  const unexpectedInline: string[] = []
  for (const file of files) {
    if (isNonPostgresSqlModule(file))
      continue
    const before = templates.length
    const extracted = extractQueries(file, readFileSync(file, 'utf8'), templates)
    if (extracted.queries.length && !ALLOWED_INLINE_STATIC_FILES.has(file)) {
      for (const q of extracted.queries)
        unexpectedInline.push(q.location)
    }
    queries.push(...extracted.queries)
    if (extracted.dynamic.length !== templates.length - before)
      throw new Error('Unclassified SQL in ' + file)
  }
  if (unexpectedInline.length) {
    throw new Error(
      'Inline static PostgreSQL queries must live in .sql files (generated with bun run db:generate-queries):\n'
      + unexpectedInline.join('\n'),
    )
  }

  const { traceBuilders } = await import('./reylo-trace')
  const observed = traceBuilders(templates)
  const { DEPLOY_REPORT_SELECT_SQL, DEPLOY_REPORT_CONSUME_SQL } = await import('../backend/functions/_backend/utils/deploy_report.ts')
  const { occupiedBuilderSlotsSql } = await import('../backend/functions/_backend/public/build/concurrency.ts')
  const { buildChannelInsertOrExistingSql } = await import('../backend/functions/_backend/utils/channel_insert.ts')
  const { buildReplicationQuery } = await import('../backend/functions/_backend/public/replication.ts')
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
  // Every `.extend()` shape of the shared bases, as Postgres will run it.
  const { sharedExtendProfiles } = await import('../backend/functions/_backend/utils/shared_queries/extend_profiles.ts')
  for (const { location, sql } of sharedExtendProfiles())
    queries.push({ location, sql: uniqueSlots(sql) })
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

  const dir = mkdtempSync(join(tmpdir(), 'capgo-reylo-dyn-'))
  try {
    if (queries.length === 0)
      throw new Error('No dynamic queries collected for Reylo analysis')
    const pending = queries.map(({ sql }, index) => ({ sql, index })).filter(({ sql }) => !verified.has(sql))
    // Reylo does not cache these, so split them between processes, round-robin to even out the work.
    const shardCount = Math.min(REYLO_CONCURRENCY, pending.length)
    const shards = Array.from({ length: shardCount }, (_, shard) => join(dir, 'shard-' + shard))
    for (const shard of shards)
      mkdirSync(shard)
    pending.forEach(({ sql, index }, i) => writeFileSync(join(shards[i % shards.length], index + '.sql'), sql))
    const settled = await Promise.allSettled(shards.map(shard => runReylo(['analyze', shard], database)))
    const results = settled
      .filter((entry): entry is PromiseFulfilledResult<Awaited<ReturnType<typeof runReylo>>> => entry.status === 'fulfilled')
      .map(entry => entry.value)
    const rejections = settled
      .filter((entry): entry is PromiseRejectedResult => entry.status === 'rejected')
      .map(entry => entry.reason)
    const stderr = results.map(result => result.stderr).filter(Boolean).join('\n')
    if (rejections.length > 0) {
      const reasons = rejections.map(reason => reason instanceof Error ? reason.message : String(reason))
      if (stderr)
        reasons.push(stderr)
      throw new Error(reasons.join('\n'), { cause: rejections[0] })
    }
    const descriptors = results
      .flatMap(result => result.stdout.trim().split('\n').filter(Boolean))
      .map((line) => {
        try {
          const descriptor = JSON.parse(line)
          return { index: Number(basename(descriptor.file, '.sql')), diagnostics: descriptor.diagnostics ?? [] }
        }
        catch (cause) {
          const detail = stderr || line
          throw new Error(`Reylo emitted non-JSON output while analyzing dynamic queries: ${detail}`, { cause })
        }
      })
      .sort((a, b) => a.index - b.index)
    if (pending.length && !descriptors.length)
      throw new Error(stderr || 'Reylo produced no descriptors for dynamic queries')
    const seen = new Set<number>()
    for (const { index, diagnostics } of descriptors) {
      seen.add(index)
      for (const diagnostic of diagnostics) {
        if (diagnostic.severity !== 'warning')
          console.error(queries[index].location, diagnostic.message)
      }
    }
    if (results.some(result => !result.ok) || seen.size !== pending.length)
      throw new Error(stderr || 'Incomplete Reylo analysis of dynamic queries')
    verified.save()
    if (process.argv.includes('--verbose'))
      console.log('Dynamic SQL templates:', coverage.report.join('\n'))
    console.log(
      `Reylo ${writeMode ? 'generated' : 'verified'} ${trackedSqlFiles.length} native .sql files across ${QUERY_MODULES.length} modules, plus ${queries.length} dynamic/builder statements (${queries.length - pending.length} cached, ${coverage.postgres} PostgreSQL templates covered, ${coverage.composed} via builders, ${coverage.cloudflare} Analytics Engine templates). Zero uncovered.`,
    )
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main)
  await main()
