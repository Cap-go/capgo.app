import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { ConsoleQueryOperation, ConsoleQueryRequest, ConsoleQueryResult } from './console_query_sql.ts'
import { Hono } from 'hono/tiny'
import { LEGACY_CLI_REST_RPCS, LEGACY_CLI_REST_TABLES } from '../utils/legacy_cli_rest_allowlist.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { runConsoleQuery } from './console_query_run.ts'
import { ConsoleQueryError } from './console_query_sql.ts'

// CLIs older than 8.90.1 upload bundles with supabase-js, which calls PostgREST
// on sb.capgo.app. The legacy_cli_manifest_warning snippet sends the upload
// calls here. Each PostgREST request becomes a console query, runs as anon with
// the CLI's `capgkey` header (what get_apikey_header() reads, as on PostgREST),
// and the answer keeps the PostgREST wire format that supabase-js parses.

const OBJECT_MEDIA_TYPE = 'application/vnd.pgrst.object+json'
const RESERVED_PARAMS = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'])
const MAX_HEADER_VALUE = 1024

export interface LegacyRestInput {
  method: string
  // Path after /v1/, such as `channels` or `rpc/is_paying_org`.
  path: string
  search: URLSearchParams
  accept: string | null
  prefer: string | null
  body: unknown
}

export interface LegacyRestPlan {
  query: ConsoleQueryRequest
  verb: 'read' | 'head' | 'insert' | 'update' | 'delete' | 'rpc'
  // Accept: application/vnd.pgrst.object+json (`.single()`).
  object: boolean
  representation: boolean
  count: boolean
}

function fail(message: string, code = 'PGRST100', status = 400): never {
  throw new ConsoleQueryError(code, message, status)
}

function preferTokens(prefer: string | null): Set<string> {
  return new Set((prefer ?? '').split(',').map(token => token.trim()).filter(Boolean))
}

function acceptsObject(accept: string | null): boolean {
  return (accept ?? '').split(',').some(type => type.split(';')[0]?.trim() === OBJECT_MEDIA_TYPE)
}

// Top-level comma split that leaves `or=(a.eq.1,b.in.(1,2))` and quoted values whole.
function splitTop(input: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quoted = false
  let current = ''
  for (const char of input) {
    if (char === '"')
      quoted = !quoted
    if (!quoted && char === '(')
      depth++
    if (!quoted && char === ')')
      depth--
    if (!quoted && depth === 0 && char === ',') {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

function orderOperations(value: string): ConsoleQueryOperation[] {
  return splitTop(value).map((term) => {
    const [column, ...modifiers] = term.trim().split('.')
    if (!column)
      fail('Invalid order')
    const options: Record<string, unknown> = {}
    for (const modifier of modifiers) {
      if (modifier === 'asc')
        options.ascending = true
      else if (modifier === 'desc')
        options.ascending = false
      else if (modifier === 'nullsfirst')
        options.nullsFirst = true
      else if (modifier === 'nullslast')
        options.nullsFirst = false
      else
        fail('Invalid order')
    }
    return { method: 'order', args: [column, options] }
  })
}

// `col=eq.x`, `col=not.in.(1,2)` and `or=(...)` become builder filter calls.
function filterOperation(key: string, value: string): ConsoleQueryOperation {
  if (key === 'or') {
    if (!value.startsWith('(') || !value.endsWith(')'))
      fail('Invalid filter')
    return { method: 'or', args: [value.slice(1, -1)] }
  }
  const negated = value.startsWith('not.')
  const rest = negated ? value.slice(4) : value
  const dot = rest.indexOf('.')
  if (dot <= 0)
    fail('Invalid filter')
  const operator = rest.slice(0, dot)
  return { method: 'filter', args: [key, negated ? `not.${operator}` : operator, rest.slice(dot + 1)] }
}

function pageOperation(search: URLSearchParams): ConsoleQueryOperation | null {
  const limitText = search.get('limit')
  const offsetText = search.get('offset')
  const limit = limitText === null ? null : Number(limitText)
  const offset = offsetText === null ? 0 : Number(offsetText)
  if ((limit !== null && (!Number.isInteger(limit) || limit < 0)) || !Number.isInteger(offset) || offset < 0)
    fail('Invalid limit')
  if (offset > 0) {
    if (limit === null)
      fail('Offset requires a limit')
    if (limit === 0)
      fail('Invalid limit')
    return { method: 'range', args: [offset, offset + limit - 1] }
  }
  return limit === null ? null : { method: 'limit', args: [limit] }
}

function insertOperation(input: LegacyRestInput, prefer: Set<string>): ConsoleQueryOperation {
  const ignoreDuplicates = prefer.has('resolution=ignore-duplicates')
  if (ignoreDuplicates || prefer.has('resolution=merge-duplicates'))
    return { method: 'upsert', args: [input.body, { onConflict: input.search.get('on_conflict') ?? undefined, ignoreDuplicates }] }
  return { method: 'insert', args: [input.body] }
}

function writeOperation(method: string, input: LegacyRestInput, prefer: Set<string>): { verb: 'insert' | 'update' | 'delete', operation: ConsoleQueryOperation } {
  switch (method) {
    case 'POST': return { verb: 'insert', operation: insertOperation(input, prefer) }
    case 'PATCH': return { verb: 'update', operation: { method: 'update', args: [input.body] } }
    case 'DELETE': return { verb: 'delete', operation: { method: 'delete', args: [] } }
    default: return fail('Unsupported method', 'PGRST117', 405)
  }
}

function appendTableModifiers(operations: ConsoleQueryOperation[], search: URLSearchParams, verb: LegacyRestPlan['verb']): void {
  // PostgREST ignores filters on an insert; the compiler never applies them there.
  if (verb !== 'insert') {
    for (const [key, value] of search) {
      if (!RESERVED_PARAMS.has(key))
        operations.push(filterOperation(key, value))
    }
  }
  const order = search.get('order')
  if (order)
    operations.push(...orderOperations(order))
  const page = pageOperation(search)
  if (page)
    operations.push(page)
}

function tablePlan(name: string, input: LegacyRestInput): LegacyRestPlan {
  const method = input.method.toUpperCase()
  const prefer = preferTokens(input.prefer)
  const count = [...prefer].some(token => /^count=(?:exact|planned|estimated)$/.test(token))
  const object = acceptsObject(input.accept)
  const select = input.search.get('select') ?? '*'
  const operations: ConsoleQueryOperation[] = []
  let verb: LegacyRestPlan['verb']
  let representation = false

  if (method === 'GET' || method === 'HEAD') {
    verb = method === 'HEAD' ? 'head' : 'read'
    operations.push({ method: 'select', args: [select, { count: count ? 'exact' : undefined, head: method === 'HEAD' }] })
  }
  else {
    const write = writeOperation(method, input, prefer)
    verb = write.verb
    operations.push(write.operation)
    representation = prefer.has('return=representation')
    if (representation)
      operations.push({ method: 'select', args: [select] })
  }

  appendTableModifiers(operations, input.search, verb)
  if (object && verb !== 'head')
    operations.push({ method: 'single', args: [] })

  return { query: { kind: 'table', name, args: [], operations }, verb, object, representation, count }
}

function rpcPlan(name: string, input: LegacyRestInput): LegacyRestPlan {
  const method = input.method.toUpperCase()
  let args: Record<string, unknown>
  if (method === 'POST') {
    const body = input.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body))
      fail('Invalid RPC arguments', 'PGRST102')
    args = body as Record<string, unknown>
  }
  else if (method === 'GET') {
    args = {}
    for (const [key, value] of input.search) {
      if (!RESERVED_PARAMS.has(key))
        args[key] = value
    }
  }
  else {
    fail('Unsupported method', 'PGRST117', 405)
  }
  // `.single()` on an RPC is applied to the answer: a scalar stays as is, the
  // same as PostgREST, and only a set must hold exactly one row.
  return { query: { kind: 'rpc', name, args: [args], operations: [] }, verb: 'rpc', object: acceptsObject(input.accept), representation: true, count: false }
}

export function legacyRestPlan(input: LegacyRestInput): LegacyRestPlan {
  const match = /^(rpc\/)?([a-z_][a-z0-9_]*)$/.exec(input.path)
  if (!match)
    fail('Unsupported path', 'PGRST125', 404)
  const name = match[2]
  if (match[1]) {
    if (!LEGACY_CLI_REST_RPCS.has(name))
      fail(`Could not find the function public.${name}`, 'PGRST202', 404)
    return rpcPlan(name, input)
  }
  if (!LEGACY_CLI_REST_TABLES.has(name))
    fail(`Could not find the table public.${name}`, 'PGRST205', 404)
  return tablePlan(name, input)
}

export interface LegacyRestResponse {
  status: number
  body: string | null
  headers: Record<string, string>
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }

function errorResponse(status: number, code: string, message: string, details: string | null = null): LegacyRestResponse {
  return { status, body: JSON.stringify({ code, details, hint: null, message }), headers: { ...JSON_HEADERS } }
}

function contentRange(rows: number, total: number | null): string {
  const range = rows > 0 ? `0-${rows - 1}` : '*'
  return `${range}/${total ?? '*'}`
}

function rowCount(data: unknown): number {
  if (Array.isArray(data))
    return data.length
  return data == null ? 0 : 1
}

function writeStatus(plan: LegacyRestPlan): number {
  if (plan.verb === 'insert')
    return 201
  return plan.representation ? 200 : 204
}

// Same statuses and bodies as PostgREST: 201 for an insert, 204 for a write
// without representation, Content-Range for a count, and the error object.
export function legacyRestResponse(plan: LegacyRestPlan, result: ConsoleQueryResult): LegacyRestResponse {
  if (result.error)
    return errorResponse(result.status, result.error.code, result.error.message, result.error.details)

  if (plan.verb === 'rpc') {
    let data = result.data
    if (plan.object && Array.isArray(data)) {
      if (data.length !== 1)
        return errorResponse(406, 'PGRST116', 'JSON object requested, multiple (or no) rows returned', `The result contains ${data.length} rows`)
      data = data[0]
    }
    return { status: 200, body: JSON.stringify(data ?? null), headers: { ...JSON_HEADERS } }
  }

  if (plan.verb === 'head')
    return { status: 200, body: null, headers: { ...JSON_HEADERS, 'content-range': contentRange(0, result.count) } }

  const rows = rowCount(result.data)
  const headers: Record<string, string> = { ...JSON_HEADERS }
  if (plan.count || plan.verb === 'read')
    headers['content-range'] = contentRange(rows, plan.count ? result.count : null)

  if (plan.verb === 'read')
    return { status: 200, body: JSON.stringify(result.data ?? []), headers }

  const status = writeStatus(plan)
  if (!plan.representation)
    return { status, body: null, headers }
  return { status, body: JSON.stringify(result.data ?? []), headers }
}

// PostgREST exposes request headers to SQL with lowercase names. Only the
// API key the CLI sends is needed by the upload RPCs and RLS policies.
export function legacyRestHeaders(capgkey: string | undefined): Record<string, string> {
  if (!capgkey || capgkey.length > MAX_HEADER_VALUE)
    return {}
  return { capgkey }
}

function send(response: LegacyRestResponse): Response {
  return new Response(response.body, { status: response.status, headers: response.headers })
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text()
  if (!text.trim())
    return undefined
  try {
    return JSON.parse(text)
  }
  catch {
    throw new ConsoleQueryError('PGRST102', 'Empty or invalid json', 400)
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.all('/v1/*', async (c) => {
  const url = new URL(c.req.url)
  const path = url.pathname.replace(/^.*?\/v1\//, '')
  let plan: LegacyRestPlan
  try {
    const method = c.req.method.toUpperCase()
    const body = method === 'GET' || method === 'HEAD' || method === 'DELETE' ? undefined : await readJsonBody(c.req.raw)
    plan = legacyRestPlan({
      method,
      path,
      search: url.searchParams,
      accept: c.req.header('accept') ?? null,
      prefer: c.req.header('prefer') ?? null,
      body,
    })
  }
  catch (error) {
    if (error instanceof ConsoleQueryError)
      return send(errorResponse(error.status, error.code, error.message, error.details))
    throw error
  }

  try {
    const result = await runConsoleQuery(c, plan.query, { role: 'anon', headers: legacyRestHeaders(c.req.header('capgkey')) })
    cloudlog({ requestId: c.get('requestId'), message: 'legacy cli rest', kind: plan.query.kind, name: plan.query.name, verb: plan.verb, status: result.status, client: c.req.header('x-client-info') ?? null })
    return send(legacyRestResponse(plan, result))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'legacy cli rest failed', kind: plan.query.kind, name: plan.query.name, error })
    return send(errorResponse(503, 'PGRST001', 'Database client error. Retrying the connection.'))
  }
})
