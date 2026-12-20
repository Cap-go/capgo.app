import { isQueryFailure } from './pg_executor.ts'
const TRANSIENT_NODE_ERROR_CODES = new Set([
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

const TRANSIENT_PG_SQLSTATES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '53400',
  '57014',
  '40P01',
])

const PGBOUNCER_TRANSIENT_LOGIN_RETRY_RE = /server login has been failing, cached error: (?:connect failed|server conn crashed\?|server_(?:connect|login)_timeout)/i
const SERVER_CLOSED_UNEXPECTEDLY_RE = /server closed the connection unexpectedly/i
const PG_BACKEND_UNAVAILABLE_RE = /remaining connection slots are reserved|the database system is (?:starting up|shutting down|in recovery mode)/i

// Split into small patterns so each stays readable (and under Sonar's regex complexity limit).
const TRANSIENT_ERROR_MESSAGE_PATTERNS = [
  /connection (?:terminated|ended|closed|refused|reset)/i,
  /timeout exceeded when trying to connect/i,
  /pool acquire timed out/i,
  /connect(?:ion)? timed? ?out/i,
  /canceling statement due to (?:(?:statement|lock) timeout|conflict with recovery)/i,
  /network[ _]?error/i,
  /socket hang up|hyperdrive|too many clients already|waiting for an open slot/i,
  /timed out while (?:waiting for a message from the origin database|creating a new server connection)/i,
  PGBOUNCER_TRANSIENT_LOGIN_RETRY_RE,
  SERVER_CLOSED_UNEXPECTEDLY_RE,
  PG_BACKEND_UNAVAILABLE_RE,
]

function isTransientErrorMessage(message: string): boolean {
  return TRANSIENT_ERROR_MESSAGE_PATTERNS.some(pattern => pattern.test(message))
}

const DRIZZLE_ERROR_NAMES = new Set(['DrizzleError', 'DrizzleQueryError', 'TransactionRollbackError'])

const DATABASE_MESSAGE_RE = /Failed query:|(?:FROM|INTO|UPDATE|SELECT|INSERT|DELETE)\s+(?:[\w"$]+\.)?[\w"$]+|relation\s+"[^"]+"\s+does not exist|Connection terminated unexpectedly|timeout exceeded when trying to connect|pool acquire timed out|too many clients already|canceling statement due to/i

const PG_CONNECTION_MESSAGE_PATTERNS = [
  /postgres(?:ql)?(?:[.:@/\s]|$|-)|hyperdrive|pgbouncer|encountered a connection error|not queryable/i,
  /db\.[\w.-]+\.supabase\.(?:co|com)|neon\.tech|\.pooler\.|aws-.*-pooler/i,
  /server login has been failing, cached error:|server_login_retry/i,
  SERVER_CLOSED_UNEXPECTEDLY_RE,
  PG_BACKEND_UNAVAILABLE_RE,
]

function isPgConnectionMessage(message: string): boolean {
  return PG_CONNECTION_MESSAGE_PATTERNS.some(pattern => pattern.test(message))
}

const PG_CONNECT_PORTS = new Set([5432, 5433, 54322, 6543, 6432])

const PG_CONNECT_PORT_MESSAGE_RE = /:(5432|5433|54322|6543|6432)\b/

const PG_SEVERITY_RE = /^(?:ERROR|FATAL|PANIC|WARNING|NOTICE|INFO|LOG|DEBUG)$/i

function isPostgresSqlStateCode(code: string): boolean {
  if (code.length !== 5 || TRANSIENT_NODE_ERROR_CODES.has(code))
    return false
  if (/^[0-9]{2}[0-9A-Z]{3}$/.test(code))
    return true
  if (/^P[0-9]{4}$/.test(code))
    return true
  return TRANSIENT_PG_SQLSTATES.has(code)
}

function hasPgProtocolMetadata(error: unknown): boolean {
  const severity = readPgErrorField(error, 'severity')
  if (typeof severity === 'string' && PG_SEVERITY_RE.test(severity))
    return true

  for (const field of ['routine', 'schema', 'table', 'column', 'detail', 'internalQuery', 'constraint']) {
    if (readPgErrorField(error, field) !== undefined)
      return true
  }

  return false
}

function readConnectPort(error: unknown): number | undefined {
  const port = readPgErrorField(error, 'port')
  if (typeof port === 'number' && Number.isFinite(port))
    return port

  const message = readPgErrorField(error, 'message')
  if (typeof message !== 'string')
    return undefined

  const portMatch = message.match(/:(\d{2,5})\b/)
  if (!portMatch)
    return undefined

  const parsedPort = Number(portMatch[1])
  return Number.isFinite(parsedPort) ? parsedPort : undefined
}

function isNodePgConnectError(error: unknown): boolean {
  const code = readPgErrorField(error, 'code')
  if (typeof code !== 'string' || !TRANSIENT_NODE_ERROR_CODES.has(code))
    return false

  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string') {
    if (DATABASE_MESSAGE_RE.test(message) || isPgConnectionMessage(message))
      return true
    if (PG_CONNECT_PORT_MESSAGE_RE.test(message))
      return true
  }

  const port = readConnectPort(error)
  return typeof port === 'number' && PG_CONNECT_PORTS.has(port)
}

export function readPgErrorField(error: unknown, key: string): unknown {
  if (!error || typeof error !== 'object')
    return undefined
  return (error as Record<string, unknown>)[key]
}

export function readPgErrorCode(error: unknown, depth = 0): string | undefined {
  if (!error || depth > 6)
    return undefined

  const code = readPgErrorField(error, 'code')
  if (typeof code === 'string' && code.length > 0)
    return code

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined)
    return readPgErrorCode(cause, depth + 1)

  return undefined
}

function redactPgErrorCauseMessage(message: string): string {
  return message
    .replace(/'(?:''|[^'])*'/g, '\'?\'')
    .replace(/"(?:""|[^"])*"/g, '"?"')
    .replace(/\([^)]+\)=\([^)]+\)/g, '(?)=(?)')
    .replace(/\s+/g, ' ')
    .slice(0, 500)
}

/** First non-Drizzle-wrapper message in the cause chain (safe for exception titles). */
export function readPgErrorCauseMessage(error: unknown, depth = 0): string | undefined {
  if (!error || depth > 6)
    return undefined

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined) {
    const nested = readPgErrorCauseMessage(cause, depth + 1)
    if (nested)
      return nested
  }

  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string' && message.length > 0 && !/^Failed query:/i.test(message))
    return redactPgErrorCauseMessage(message)

  return undefined
}

export function isTransientPgError(error: unknown, depth = 0): boolean {
  if (!error || depth > 6)
    return false

  if (typeof error === 'string')
    return isTransientErrorMessage(error)

  const code = readPgErrorField(error, 'code')
  if (typeof code === 'string') {
    if (TRANSIENT_NODE_ERROR_CODES.has(code) || TRANSIENT_PG_SQLSTATES.has(code))
      return true
  }

  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string' && isTransientErrorMessage(message))
    return true

  const errno = readPgErrorField(error, 'errno')
  if (typeof errno === 'string' && TRANSIENT_NODE_ERROR_CODES.has(errno))
    return true

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined && isTransientPgError(cause, depth + 1))
    return true

  const errors = readPgErrorField(error, 'errors')
  if (Array.isArray(errors))
    return errors.some(entry => isTransientPgError(entry, depth + 1))

  return false
}

export function isDatabaseOriginError(error: unknown, depth = 0): boolean {
  if (!error || depth > 6)
    return false

  if (typeof error === 'object') {
    if (isQueryFailure(error))
      return true
    const name = readPgErrorField(error, 'name')
    if (typeof name === 'string' && DRIZZLE_ERROR_NAMES.has(name))
      return true

    if (hasPgProtocolMetadata(error))
      return true

    const code = readPgErrorField(error, 'code')
    if (typeof code === 'string') {
      if (isPostgresSqlStateCode(code))
        return true
      if (isNodePgConnectError(error))
        return true
    }

    const message = readPgErrorField(error, 'message')
    if (typeof message === 'string') {
      if (DATABASE_MESSAGE_RE.test(message))
        return true
      if (isPgConnectionMessage(message))
        return true
    }
  }

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined && isDatabaseOriginError(cause, depth + 1))
    return true

  const errors = readPgErrorField(error, 'errors')
  if (Array.isArray(errors))
    return errors.some(entry => isDatabaseOriginError(entry, depth + 1))

  return false
}

export function isTransientDatabaseError(error: unknown): boolean {
  return isTransientPgError(error) && isDatabaseOriginError(error)
}

const READ_ONLY_PG_CONNECTION_RETRY_MESSAGE_PATTERNS = [
  // Require database origin below. Other transports also report closed connections.
  /^connection is closed$/i,
  /not queryable|encountered a connection error|connection terminated|timed out while creating a new server connection/i,
  PGBOUNCER_TRANSIENT_LOGIN_RETRY_RE,
  SERVER_CLOSED_UNEXPECTEDLY_RE,
]

function isReadOnlyPgConnectionRetryMessage(message: string): boolean {
  // Cloudflare Workers sockets can surface a closed socket without a Node error code.
  return message === 'This socket has been closed.'
    || READ_ONLY_PG_CONNECTION_RETRY_MESSAGE_PATTERNS.some(pattern => pattern.test(message))
}

function hasReadOnlyPgConnectionRetrySignal(error: unknown, depth = 0): boolean {
  if (!error || depth > 6)
    return false

  const code = readPgErrorField(error, 'code')
  if (code === 'ECONNRESET')
    return true

  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string' && isReadOnlyPgConnectionRetryMessage(message))
    return true

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined && hasReadOnlyPgConnectionRetrySignal(cause, depth + 1))
    return true

  const errors = readPgErrorField(error, 'errors')
  if (Array.isArray(errors))
    return errors.some(entry => hasReadOnlyPgConnectionRetrySignal(entry, depth + 1))

  return false
}

/** Narrow retry gate for /updates read-only Hyperdrive sessions (connection loss only). */
export function isReadOnlyPgConnectionRetryError(error: unknown): boolean {
  return isDatabaseOriginError(error) && hasReadOnlyPgConnectionRetrySignal(error)
}

/** Primary-client auth/files retry: shared transients plus dead Hyperdrive clients. */
export function isFreshPgClientRetryError(error: unknown): boolean {
  return isTransientPgError(error) || isReadOnlyPgConnectionRetryError(error)
}

export function readQuickErrorOriginalCause(error: unknown): unknown {
  const cause = readPgErrorField(error, 'cause')
  if (!cause || typeof cause !== 'object')
    return undefined
  return readPgErrorField(cause, 'originalCause')
}

function collectErrorMessages(error: unknown, depth = 0): string[] {
  if (!error || depth > 4)
    return []

  const messages: string[] = []
  const message = readPgErrorField(error, 'message')
  if (typeof message === 'string' && message.length > 0)
    messages.push(message)

  const cause = readPgErrorField(error, 'cause')
  if (cause !== undefined)
    messages.push(...collectErrorMessages(cause, depth + 1))

  return messages
}

function fingerprintPgCode(error: unknown): string | undefined {
  const code = readPgErrorCode(error)
  return code ? `pg:${code}` : undefined
}

export function drizzleErrorFingerprintSegment(error: unknown): string | undefined {
  const combined = collectErrorMessages(error).join('\n')
  if (!combined)
    return undefined

  const tableMatch = combined.match(/(?:FROM|INTO|UPDATE)\s+(?:(?:[a-z_][\w$]*|"[^"]+")\.)?["']?([a-z_][\w$]*)/i)
    ?? combined.match(/from\s+["']([a-z_][\w$]*)["']/i)
  if (tableMatch?.[1]) {
    const pgCode = fingerprintPgCode(error)
    return pgCode ? `${tableMatch[1]}:${pgCode}` : tableMatch[1]
  }

  return fingerprintPgCode(error) ?? combined.replace(/\s+/g, ' ').slice(0, 120)
}
