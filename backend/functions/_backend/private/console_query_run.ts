import type { Context } from 'hono'
import type { JWTClaims } from '../utils/hono.ts'
import type { PgQueryClient } from '../utils/pg.ts'
import type { ConsoleQueryRequest, ConsoleQueryResult, QueryCatalog, QueryColumn, QueryForeignKey, QueryFunction } from './console_query_sql.ts'
import { escapeLiteral } from '../plugin_runtime/utils/pg_driver.ts'
import { CONSOLE_RPCS } from '../utils/console_query_allowlist.ts'
import { LEGACY_CLI_REST_RPCS } from '../utils/legacy_cli_rest_allowlist.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { readPgErrorField } from '../utils/pg_errors.ts'
import { isSessionReset } from '../utils/session_reset.ts'
import { compileConsoleQuery, ConsoleQueryError, consoleQueryFailure, functionFromCatalogRow, shapeConsoleQueryResult } from './console_query_sql.ts'
import { readConsoleQueryCatalog as readConsoleQueryCatalogQuery } from './queries.generated.ts'

// Console reads and writes stay on the primary. RLS calls auth.uid() and other
// functions that logical replicas do not have.
// An anon session may carry the request headers PostgREST would expose to SQL.
// Legacy CLIs authenticate with the `capgkey` header, which get_apikey_header() reads.
export type ConsoleQuerySession = { role: 'authenticated', claims: JWTClaims } | { role: 'anon', headers?: Record<string, string> }

interface FunctionRow {
  name: string
  returns_set: boolean
  arg_count: number
  arg_names: Array<string | null> | null
  arg_modes: string[] | null
  return_kind: string
  arg_types: string[] | null
  default_count: number | string | null
}

// Workers can abandon pending I/O when its request ends. Only share completed metadata.
let cachedCatalog: QueryCatalog | null = null

export function clearConsoleQueryCatalogCache() {
  cachedCatalog = null
}

interface CatalogQueryRow {
  columns: Array<{ table_name: string, column_name: string, udt: string }> | null
  foreign_keys: QueryForeignKey[] | null
  functions: FunctionRow[] | null
}

export function catalogFromPayload(row: CatalogQueryRow): QueryCatalog {
  const columnMap = new Map<string, QueryColumn[]>()
  for (const column of row.columns ?? []) {
    const list = columnMap.get(column.table_name) ?? []
    list.push({ name: column.column_name, udt: column.udt })
    columnMap.set(column.table_name, list)
  }
  const functions: QueryFunction[] = []
  for (const entry of row.functions ?? []) {
    const fn = functionFromCatalogRow(entry)
    if (fn)
      functions.push(fn)
  }
  return { columns: columnMap, foreignKeys: row.foreign_keys ?? [], functions }
}

export async function readConsoleQueryCatalog(client: PgQueryClient): Promise<QueryCatalog> {
  const row = await readConsoleQueryCatalogQuery.run(client, {
    rpcNames: [...new Set([...CONSOLE_RPCS, ...LEGACY_CLI_REST_RPCS])],
  })
  return catalogFromPayload(row as unknown as CatalogQueryRow)
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result))
    return result as Array<Record<string, unknown>>
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown }).rows))
    return (result as { rows: Array<Record<string, unknown>> }).rows
  return []
}

const NODE_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
])

function isInfrastructureSqlState(code: string): boolean {
  // Connection, capacity, and shutdown. A statement timeout (57014) stays a query result.
  return code.startsWith('08') || code.startsWith('53') || code === '57P01' || code === '57P02' || code === '57P03'
}

function isDriverQueryError(error: unknown, code: string): boolean {
  if (!/^[0-9A-Z]{5}$/.test(code))
    return false
  const severity = readPgErrorField(error, 'severity')
  if (typeof severity === 'string' && /^(?:ERROR|FATAL|PANIC|WARNING)$/i.test(severity))
    return true
  if (readPgErrorField(error, 'routine') !== undefined)
    return true
  return readPgErrorField(error, 'name') === 'DatabaseError'
}

function driverMessage(error: unknown): string {
  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string' && message.length > 0 && !message.startsWith('Failed query:'))
    return message
  return 'Database error'
}

// Connection and node failures stay thrown so a read can retry. Only a driver
// SQLSTATE becomes the PostgREST-shaped body, and never a query wrapper message.
export function readSqlError(error: unknown): { code: string, message: string } | null {
  let current: unknown = error
  for (let depth = 0; depth < 8 && current; depth++) {
    const code = readPgErrorField(current, 'code')
    if (typeof code === 'string') {
      if (NODE_ERROR_CODES.has(code) || isInfrastructureSqlState(code))
        return null
      if (isDriverQueryError(current, code))
        return { code, message: driverMessage(current) }
    }
    current = readPgErrorField(current, 'cause')
  }
  return null
}

export function statusForSqlState(code: string, role: ConsoleQuerySession['role']): number {
  // 42501 is "permission denied". An anonymous caller has no session (401).
  // An authenticated caller does, so the same SQLSTATE is forbidden (403).
  if (code === '42501')
    return role === 'authenticated' ? 403 : 401
  if (code.startsWith('23'))
    return 409
  return 400
}

// Thrown inside the transaction so withPgTransaction rolls the statement back.
// PostgREST does the same when .single() / .maybeSingle() rejects the row count:
// the caller sees the error and the mutation does not stay committed.
export class ConsoleQueryRollback extends Error {
  readonly result: ConsoleQueryResult

  constructor(result: ConsoleQueryResult) {
    super(result.error?.message ?? 'console query failed')
    this.name = 'ConsoleQueryRollback'
    this.result = result
  }
}

export function finishConsoleQuery(result: ConsoleQueryResult): ConsoleQueryResult {
  if (result.error)
    throw new ConsoleQueryRollback(result)
  return result
}

// Claims are escaped literals in the same pipeline as BEGIN. A parameterized
// multi-statement query is rejected by Postgres. The role word is one of the
// two fixed roles, never a value from the token.
export function consoleRoleSetupSql(session: ConsoleQuerySession): string {
  const claims = session.role === 'authenticated'
    ? { ...session.claims, sub: session.claims.sub, role: 'authenticated' }
    : { role: 'anon' }
  const role = session.role === 'anon' ? 'anon' : 'authenticated'
  const headers = session.role === 'anon' ? session.headers ?? {} : {}
  return `SELECT
    pg_catalog.set_config('request.jwt.claims', ${escapeLiteral(JSON.stringify(claims))}, true) AS setting_request_jwt_claims,
    pg_catalog.set_config('request.jwt.claim.sub', ${escapeLiteral(session.role === 'authenticated' ? session.claims.sub : '')}, true) AS setting_request_jwt_claim_sub,
    pg_catalog.set_config('request.jwt.claim.role', ${escapeLiteral(role)}, true) AS setting_request_jwt_claim_role,
    pg_catalog.set_config('request.jwt.claim.email', ${escapeLiteral(session.role === 'authenticated' ? session.claims.email ?? '' : '')}, true) AS setting_request_jwt_claim_email,
    pg_catalog.set_config('request.jwt.claim.aal', ${escapeLiteral(session.role === 'authenticated' ? session.claims.aal ?? '' : '')}, true) AS setting_request_jwt_claim_aal,
    pg_catalog.set_config('request.headers', ${escapeLiteral(JSON.stringify(headers))}, true) AS setting_request_headers;
SET LOCAL ROLE ${role};
SET LOCAL row_security = on`
}

async function executeCompiled(client: PgQueryClient, compiled: ReturnType<typeof compileConsoleQuery>): Promise<ConsoleQueryResult> {
  // Filters carry emails and search text. Keep them out of the query log.
  const result = await client.query(compiled.text, compiled.values)
  return finishConsoleQuery(shapeConsoleQueryResult(compiled, rowsOf(result)))
}

// RPCs that give someone access or schedule the account's deletion. Reads stay on
// the middleware check alone.
const LASTING_RPCS = new Set([
  'accept_invitation_to_org',
  'delete_user',
  'invite_user_to_org_rbac',
  'transfer_app',
  'update_org_invite_role_rbac',
  'update_org_member_role',
  'update_tmp_invite_role_rbac',
])
const MUTATION_METHODS = new Set(['insert', 'update', 'upsert', 'delete'])

function outlivesSession(request: ConsoleQueryRequest): boolean {
  return request.kind === 'rpc'
    ? LASTING_RPCS.has(request.name)
    : request.operations.some(operation => MUTATION_METHODS.has(operation.method))
}

async function assertConsoleSessionNotReset(client: PgQueryClient, request: ConsoleQueryRequest, session: ConsoleQuerySession): Promise<void> {
  if (session.role !== 'authenticated' || !outlivesSession(request))
    return
  if (await isSessionReset(client, { authType: 'jwt', userId: session.claims.sub, claims: session.claims }))
    throw new ConsoleQueryRollback({ data: null, error: { message: 'Invalid JWT', code: 'PGRST301', details: null }, count: null, status: 401 })
}

export async function runConsoleQuery(c: Context, request: ConsoleQueryRequest, session: ConsoleQuerySession): Promise<ConsoleQueryResult> {
  const pool = await getPgClient(c, false)
  // Hosted Supabase does not make the postgres login a superuser, and
  // SET SESSION AUTHORIZATION requires one. SET LOCAL ROLE is the switch this
  // database already allows: it changes current_user and drops BYPASSRLS.
  // session_user stays the login role. The request role GUC above is what
  // user-facing checks must read. Fail closed if the role cannot be assumed.
  const setupSql = consoleRoleSetupSql(session)
  try {
    // Cold catalog reads need the transaction's database-side 10s timeout.
    // Do not replace this with a client-side timeout, which can leave SQL running.
    // The catalog read must run as the login role, before SET LOCAL ROLE.
    // A warm isolate already has it, so the role switch shares the BEGIN round trip.
    if (cachedCatalog) {
      const compiled = compileConsoleQuery(cachedCatalog, request)
      return await withPgTransaction(pool, async (client) => {
        await assertConsoleSessionNotReset(client, request, session)
        return executeCompiled(client, compiled)
      }, { appendSql: setupSql })
    }
    return await withPgTransaction(pool, async (client) => {
      const catalog = cachedCatalog ?? await readConsoleQueryCatalog(client)
      cachedCatalog ??= catalog
      const compiled = compileConsoleQuery(catalog, request)
      await client.query(setupSql)
      await assertConsoleSessionNotReset(client, request, session)
      return executeCompiled(client, compiled)
    })
  }
  catch (error) {
    if (error instanceof ConsoleQueryRollback)
      return error.result
    if (error instanceof ConsoleQueryError)
      return consoleQueryFailure(error)
    const sqlError = readSqlError(error)
    if (!sqlError)
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'console query failed', code: sqlError.code })
    return {
      data: null,
      error: { message: sqlError.message, code: sqlError.code, details: null },
      count: null,
      status: statusForSqlState(sqlError.code, session.role),
    }
  }
  finally {
    await closeClient(c, pool)
  }
}
