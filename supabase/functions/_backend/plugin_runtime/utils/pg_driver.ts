import type { ConnectConfig, Connection, QueryResult, Transport } from 'drizzle-orm/postgres/client'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { connect as connectTls } from 'node:tls'
import { connect, createPool } from 'drizzle-orm/postgres/client'
import { connect as connectWithTransport, createPool as createPoolWithTransport } from 'drizzle-orm/postgres/client/core'

export type { QueryResult }
export type QueryResultRow = Record<string, any>

export interface ClientConfig extends Pick<ConnectConfig, 'host' | 'port' | 'user' | 'password' | 'database' | 'ssl' | 'types' | 'options' | 'int8'> {
  connectionString?: string
  application_name?: string
  connectionTimeoutMillis?: number
  statement_timeout?: number
}

function certificateOptions(params: URLSearchParams) {
  const root = params.get('sslrootcert')
  const cert = params.get('sslcert')
  const key = params.get('sslkey')
  return {
    ...(root && root !== 'system' && { ca: readFileSync(root, 'utf8') }),
    ...(cert && { cert: readFileSync(cert, 'utf8') }),
    ...(key && { key: readFileSync(key, 'utf8') }),
  }
}

// Drizzle's true and 'require' encrypt without authenticating the server.
// Preserve certificate and hostname checks unless explicitly opted out.
function urlTls(params: URLSearchParams, ssl: ClientConfig['ssl']): ConnectConfig['ssl'] {
  const mode = params.get('sslmode')
  const flag = params.get('ssl')
  if (mode === 'disable' || (!mode && flag === '0'))
    return false
  const options = { ...(typeof ssl === 'object' && ssl), ...certificateOptions(params) }
  const libpq = params.get('uselibpqcompat') === 'true'
  const skipVerification = libpq && (mode === 'prefer' || (mode === 'require' && !options.ca))
  if (skipVerification || (mode || flag) === 'no-verify')
    return { ...options, rejectUnauthorized: false }
  if (libpq && (mode === 'verify-ca' || mode === 'require') && options.ca)
    return { ...options, rejectUnauthorized: true, checkServerIdentity: () => undefined }
  return { ...options, rejectUnauthorized: true }
}

function postgresTls(ssl: ClientConfig['ssl'], params?: URLSearchParams): ConnectConfig['ssl'] {
  if (params && (params.get('sslnegotiation') === 'direct' || ['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey'].some(key => params.has(key))))
    return urlTls(params, ssl)
  if (ssl !== undefined)
    return ssl === true ? 'verify-full' : ssl
  const envMode = process.env.PGSSLMODE
  if (envMode === 'no-verify')
    return 'require'
  return envMode && envMode !== 'disable' ? 'verify-full' : undefined
}

// Only sslnegotiation=direct skips the SSLRequest packet. Drizzle still owns
// authentication and the PostgreSQL protocol on the negotiated TLS stream.
const directTls: Transport = {
  connect({ host, port, ssl }, signal) {
    return new Promise((resolve, reject) => {
      if (globalThis.navigator?.userAgent === 'Cloudflare-Workers')
        throw new Error('Direct PostgreSQL TLS requires ALPN, which Cloudflare Workers do not support. Use sslnegotiation=postgres.')
      const options = {
        ...(typeof ssl === 'object' && ssl),
        host,
        port,
        servername: isIP(host) ? undefined : host,
        ALPNProtocols: ['postgresql'],
        signal,
      }
      const socket = connectTls(options, () => {
        if (socket.alpnProtocol !== 'postgresql') {
          socket.destroy(new Error('PostgreSQL direct TLS requires postgresql ALPN'))
          return
        }
        resolve(socket)
      })
      socket.once('error', reject)
    })
  },
}

// drizzle's workerd transport never closes the socket, which keeps a Durable
// Object billed for up to 15 minutes per connection (see pg_cf_transport.ts).
// Loaded on use: Node and Deno cannot load cloudflare:sockets.
const isWorkerd = globalThis.navigator?.userAgent === 'Cloudflare-Workers'
const closingWorkerdTransport: Transport = {
  connect: async (target, signal) => (await import('./pg_cf_transport.ts')).closingCfTransport.connect(target, signal),
  cancel: async (target, key, isQueryRunning) => (await import('./pg_cf_transport.ts')).closingCfTransport.cancel(target, key, isQueryRunning),
}

function connectionUrl(connectionString?: string): Pick<ConnectConfig, 'url' | 'host' | 'port' | 'user' | 'password'> & { params?: URLSearchParams } {
  if (!connectionString || (!connectionString.includes('?') && !/%2f|:\/\/\//i.test(connectionString) && !process.env.PGHOST?.startsWith('/')))
    return { url: connectionString, params: undefined }
  if (!URL.canParse(connectionString))
    throw new Error('Invalid PostgreSQL connection URL')
  const url = new URL(connectionString)
  const params = url.searchParams
  // Query parameters override the authority. Keep credentials out of URL
  // parser diagnostics and let URLSearchParams decode their escapes once.
  const user = params.get('user')
  const password = params.get('password')
  params.delete('user')
  params.delete('password')
  const host = params.get('host') || (url.hostname && decodeURIComponent(url.hostname).replace(/^\[|\]$/g, ''))
  const port = params.get('port') || url.port
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))
    throw new Error('Invalid PostgreSQL port')
  return {
    params,
    url: url.href,
    ...(user && { user }),
    ...(password && { password }),
    ...(host && { host }),
    ...(port && { port: Number(port) }),
  }
}

// The standalone driver has no lockTimeout field. Send URL timeouts as
// startup options so PostgreSQL also preserves durations such as 500ms.
function startupOptions(params: URLSearchParams | undefined, options?: string) {
  const base = params?.get('options') ?? options ?? process.env.PGOPTIONS
  if (!params)
    return base
  const values = base ? [base] : []
  for (const key of ['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout']) {
    const value = params.get(key)
    if (value === null)
      continue
    if (!/^\d+(?:\.\d+)?(?:us|ms|s|min|h|d)?$/.test(value))
      throw new Error(`Invalid PostgreSQL ${key}`)
    values.push(`-c ${key}=${value}`)
  }
  return values.join(' ') || undefined
}

export function postgresConnectionSettings(config: ClientConfig): ConnectConfig {
  const { connectionString, application_name, connectionTimeoutMillis, statement_timeout, options, ...rest } = config
  const { params, ...urlConfig } = connectionUrl(connectionString)
  const host = urlConfig.host ?? config.host ?? process.env.PGHOST
  const socketDir = host?.startsWith('/') ? host : undefined
  const port = urlConfig.port ?? config.port
  const ssl = postgresTls(config.ssl, params)
  const negotiation = params?.get('sslnegotiation') ?? process.env.PGSSLNEGOTIATION
  if (negotiation && negotiation !== 'postgres' && negotiation !== 'direct')
    throw new Error('Invalid PostgreSQL sslnegotiation option')
  if (negotiation === 'direct' && (!ssl || ssl === 'disable'))
    throw new Error('Direct PostgreSQL negotiation requires TLS')
  return {
    applicationName: params?.get('application_name') ?? application_name ?? process.env.PGAPPNAME,
    options: startupOptions(params, options),
    connectTimeout: connectionTimeoutMillis,
    statementTimeout: params?.has('statement_timeout') ? undefined : statement_timeout,
    int8: 'string',
    temporal: 'date',
    // Hyperdrive multiplexes sessions. Never depend on named plans or replay
    // an interrupted transaction. Workers also forbid runtime code generation.
    prepare: false,
    reconnect: false,
    pipeline: true,
    decode: 'interpreted',
    encode: 'interpreted',
    ...rest,
    ...urlConfig,
    ...(socketDir && { path: `${socketDir.replace(/\/$/, '')}/.s.PGSQL.${port || Number(process.env.PGPORT) || 5432}` }),
    ssl,
    ...(negotiation === 'direct' ? { transport: directTls } : isWorkerd && { transport: closingWorkerdTransport }),
  }
}

const consoleSetupPrefix = ['SELECT', '    pg_catalog.set_config('].join('\n')

// Extended protocol accepts one statement per Parse. Only separate the fixed
// transaction prologue and role suffix. Never split a literal containing claims.
function setupStatements(text: string) {
  const parts: string[] = []
  let rest = text
  const begin = /^BEGIN(?: ISOLATION LEVEL (?:SERIALIZABLE|REPEATABLE READ|READ COMMITTED))? READ (?:ONLY|WRITE); /.exec(rest)
  if (begin) {
    parts.push(begin[0].slice(0, -2))
    rest = rest.slice(begin[0].length)
    for (;;) {
      const timeout = /^SET LOCAL (?:statement_timeout|idle_in_transaction_session_timeout) = (?:\d+|'\d+(?:ms|s)'); /.exec(rest)
      if (!timeout)
        break
      parts.push(timeout[0].slice(0, -2))
      rest = rest.slice(timeout[0].length)
    }
  }
  const role = /;\nSET LOCAL ROLE (anon|authenticated);\nSET LOCAL row_security = on$/.exec(rest)
  if (role)
    parts.push(rest.slice(0, role.index), `SET LOCAL ROLE ${role[1]}`, 'SET LOCAL row_security = on')
  else
    parts.push(rest)
  return parts
}

// Track driver-origin errors so bare transport messages like "connection is closed"
// are classified as database errors without matching unrelated transports.
const queryFailures = new WeakSet<object>()
export function recordQueryFailure(error: unknown) {
  if (error && typeof error === 'object')
    queryFailures.add(error)
}
export function isQueryFailure(error: object) {
  return queryFailures.has(error)
}

const DRIZZLE_CONNECTION = Symbol.for('@drizzle/postgres:Connection')
const DRIZZLE_POOL = Symbol.for('@drizzle/postgres:Pool')

export interface PgQueryOptions {
  mode?: 'object' | 'array' | 'buffer'
  debug?: boolean
  signal?: AbortSignal
}

export class Client extends EventEmitter {
  readonly [DRIZZLE_CONNECTION] = true
  readonly isPooled: boolean = false
  protected connection?: Connection
  private readonly config: ClientConfig
  private pending = 0
  private ended = false

  constructor(config: ClientConfig = {}, connection?: Connection) {
    super()
    this.config = config
    this.connection = connection
  }

  escapeIdentifier = escapeIdentifier

  async connect() {
    if (this.connection || this.ended)
      throw new Error('Cannot reconnect a PostgreSQL client')
    const settings = postgresConnectionSettings(this.config)
    // The workerd and Deno entry points replace custom transports.
    const open = settings.transport ? connectWithTransport : connect
    let connection: Connection
    try {
      connection = await open(settings)
    }
    catch (error) {
      recordQueryFailure(error)
      throw error
    }
    if (this.ended)
      return connection.end()
    this.connection = connection
  }

  get readyForQuery() {
    return this.connection?.state === 'ready' && !this.pending
  }

  getTransactionStatus() {
    return this.connection?.txStatus ?? null
  }

  async query<R = any>(text: string, values: readonly unknown[] = [], options?: PgQueryOptions): Promise<QueryResult<R>> {
    const connection = this.connection
    if (!connection || this.ended) {
      const error = new Error('PostgreSQL connection is not active')
      recordQueryFailure(error)
      throw error
    }
    this.pending++
    try {
      if (!options && !values.length && (text.startsWith('BEGIN ') || text.startsWith(consoleSetupPrefix)) && text.includes(';')) {
        const results = await Promise.allSettled(setupStatements(text).map(sql => connection.query(sql, [], { mode: 'object' })))
        for (const result of results) {
          if (result.status === 'rejected')
            throw result.reason
        }
        return (results.at(-1) as PromiseFulfilledResult<QueryResult<R>>).value
      }
      const queryOptions = options
        ? {
            mode: options.mode ?? 'object',
            ...(options.debug ? { debug: true } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          }
        : { mode: 'object' as const }
      return await connection.query(text, values, queryOptions as never) as QueryResult<R>
    }
    catch (error) {
      recordQueryFailure(error)
      if (connection.state === 'closed' && this.listenerCount('error'))
        this.emit('error', error)
      throw error
    }
    finally {
      this.pending--
    }
  }

  async end() {
    this.ended = true
    await this.connection?.end()
    this.emit('end')
  }
}

export class PoolClient extends Client {
  override readonly isPooled = true

  release(error?: Error | boolean) {
    if (!this.connection)
      return
    const connection = this.connection
    this.connection = undefined
    this.emit('release', connection, error)
  }
}

interface PoolOptions extends ClientConfig {
  max?: number
  idleTimeoutMillis?: number
  maxLifetimeSeconds?: number
}

export class Pool extends EventEmitter {
  readonly [DRIZZLE_POOL] = true
  private readonly pool: ReturnType<typeof createPool>
  private readonly expiry = new WeakMap<Connection, number>()
  private readonly lifetime: number

  constructor({ max, idleTimeoutMillis, maxLifetimeSeconds, ...config }: PoolOptions = {}) {
    super()
    this.lifetime = (maxLifetimeSeconds ?? 0) * 1000
    const settings = postgresConnectionSettings(config)
    const pool = settings.transport ? createPoolWithTransport : createPool
    this.pool = pool({ ...settings, max, idleTimeoutMillis, acquireTimeoutMillis: config.connectionTimeoutMillis })
  }

  async connect() {
    let connection: Connection
    try {
      connection = await this.pool.acquire()
    }
    catch (error) {
      recordQueryFailure(error)
      throw error
    }
    if (this.lifetime && !this.expiry.has(connection))
      this.expiry.set(connection, Date.now() + this.lifetime)
    const client = new PoolClient({}, connection)
    client.once('release', (conn: Connection, error?: Error | boolean) => {
      this.emit('release', error, client)
      if (error || Date.now() >= (this.expiry.get(conn) ?? Infinity)) {
        void conn.end().catch(err => this.emit('error', err))
        this.emit('remove', client)
      }
      this.pool.release(conn)
    })
    this.emit('connect', client)
    this.emit('acquire', client)
    return client
  }

  async query<R = any>(text: string, values?: readonly unknown[], options?: PgQueryOptions) {
    const client = await this.connect()
    try {
      return await client.query<R>(text, values, options)
    }
    finally {
      client.release()
    }
  }

  get totalCount() {
    return this.pool.size
  }

  end() {
    return this.pool.end()
  }
}

export function escapeLiteral(value: string): string {
  if (value.includes('\0'))
    throw new Error('Postgres literal cannot contain NUL')
  const quoted = `'${value.replaceAll('\'', '\'\'').replaceAll('\\', '\\\\')}'`
  return value.includes('\\') ? ` E${quoted}` : quoted
}

export function escapeIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`
}
