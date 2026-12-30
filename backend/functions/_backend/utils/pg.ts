import type { PlanAction } from '../plugin_runtime/utils/plan_sql.ts'
import { pgExecutor } from '../plugin_runtime/utils/pg_executor.ts'
import { readChannel } from '../plugin_runtime/utils/pluginStateSelects.ts'
import type { Context } from 'hono'
import type { PoolClient } from '../plugin_runtime/utils/pg_driver.ts'
import { getRuntimeKey } from 'hono/adapter'
import { Client as StandaloneClient } from '../plugin_runtime/utils/pg_client.ts'
import { Client, Pool } from '../plugin_runtime/utils/pg_driver.ts'
import { replicationLagSecondsFromQueryRow } from '../plugin_runtime/utils/replicaFreshness.ts'
import { BEGIN_WRITE_TRANSACTION_SQL, getPgAccessMode, inheritPgAccessMode, readOnlyStartupOptions, setPgAccessMode, TRANSACTION_IDLE_TIMEOUT_MS } from '../plugin_runtime/utils/pg_transaction_mode.ts'
export { BEGIN_WRITE_TRANSACTION_SQL, TRANSACTION_IDLE_TIMEOUT_MS } from '../plugin_runtime/utils/pg_transaction_mode.ts'
import { serializePostgresError } from '../plugin_runtime/utils/postgres_error.ts'
import { backgroundTask, existInEnv, getEnv } from '../utils/utils.ts'
import { CacheHelper } from './cache.ts'
import { getChannelSelfOverride, isChannelSelfStoreEnabled } from './channelSelfStore.ts'
import { getDoRequestScope } from './do_request_scope.ts'
import { CapgoPgQueryLogger } from './pg_query_logger.ts'
import { getClientDbRegionSB } from './geolocation.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { isFreshPgClientRetryError, readPgErrorCauseMessage, readPgErrorCode } from './pg_errors.ts'
import { getAppOwner } from './queries.generated.ts'
import {
  deleteChannelDevice,
  getAppBlockProviderInfraRequests,
  getAppVersion,
  getAppVersionByDeleted,
  getAppVersionsWithPlan,
  getChannelById,
  getChannelByName,
  getChannelDeviceOverride,
  getEffectiveChannelById,
  getEffectiveChannelByName,
  getEffectiveOverrideChannel,
  getEffectivePublicChannel,
  getReplicaLag,
  getVersionManifestRows,
  listChannelsByApp,
  listChannelsByName,
  listChannelsByPublic,
  listCompatibleChannels,
  listMainChannels,
  upsertChannelDevice,
} from '../plugin_runtime/queries.generated.ts'
import { selectOne as selectOneQuery } from './shared_queries/ops.generated.ts'
import { resolveRolloutDecision } from './rollout.ts'
import { shouldRequireReadReplica, shouldSkipDirectHyperdriveFallback } from './supabase_write_guard.ts'
import { completeVersionManifest } from './version_manifest_sql.ts'

/**
 * PG client handle. On Hyperdrive (workerd) this is a per-request `Client`;
 * elsewhere it is a short-lived `Pool`.
 */
export type PgClient = Client | Pool

/** Checked-out query handle: Pool connection or a connected Hyperdrive Client. */
export type PgQueryClient = PoolClient | Client

/** Hyperdrive owns Worker↔origin cleanup; do not call `.end()` on these clients. */
const skipEndClients = new WeakSet<object>()

/**
 * Outside workerd, one request shares one Pool per database URL: each helper
 * that calls getPgClient/closeClient takes a reference, and the Pool ends when
 * the last one closes. A Pool hands every checkout its own connection, so
 * transactions stay isolated; without sharing, every helper call opened its own
 * Pool and a busy request could exhaust Postgres connections.
 */
interface SharedPool { pool: Pool, refs: number }
const sharedPoolsByRequest = new WeakMap<object, Map<string, SharedPool>>()
const sharedPoolKeys = new WeakMap<Pool, { request: object, key: string }>()

function acquireSharedPool(c: Context, key: string): Pool | null {
  const entry = sharedPoolsByRequest.get(c)?.get(key)
  if (!entry)
    return null
  entry.refs++
  return entry.pool
}

function registerSharedPool(c: Context, key: string, pool: Pool) {
  let pools = sharedPoolsByRequest.get(c)
  if (!pools) {
    pools = new Map()
    sharedPoolsByRequest.set(c, pools)
  }
  pools.set(key, { pool, refs: 1 })
  sharedPoolKeys.set(pool, { request: c, key })
}

/**
 * On workerd, Hyperdrive wants a fresh `Client` per request and never `end()`, so before this
 * every getPgClient call paid a new connection handshake. Within one request, a Client whose holder
 * called closeClient while it was idle outside a transaction goes back to an idle list and the next
 * getPgClient with the same key reuses it.
 *
 * Holders get a Proxy handle, never the Client: closing revokes the handle, so a holder that keeps
 * querying after closeClient gets its own dedicated connection instead of sharing the reused one.
 * Two holders therefore never run on the same connection at once, and transaction-local RLS
 * settings cannot cross between them.
 */
interface HyperdriveLease { client: Client, key: string, request: object, revoked: boolean, detached?: Promise<Client> }
const idleHyperdriveClients = new WeakMap<object, Map<string, Client[]>>()
const hyperdriveLeases = new WeakMap<object, HyperdriveLease>()
const brokenHyperdriveClients = new WeakSet<Client>()
const endedHyperdriveClients = new WeakSet<Client>()

function removeIdleHyperdriveClient(request: object, key: string, client: Client): void {
  const byKey = idleHyperdriveClients.get(request)
  const idle = byKey?.get(key)
  if (!idle?.length)
    return
  const next = idle.filter(entry => entry !== client)
  if (next.length > 0)
    byKey!.set(key, next)
  else
    byKey!.delete(key)
}

async function endHyperdriveClientOnce(client: Client): Promise<void> {
  if (endedHyperdriveClients.has(client))
    return
  endedHyperdriveClients.add(client)
  brokenHyperdriveClients.add(client)
  await client.end()
}

function isReusableHyperdriveClient(client: Client): boolean {
  const status = (client as Client & { getTransactionStatus?: () => string | null }).getTransactionStatus?.()
  return status === 'I' && (client as Client & { readyForQuery?: boolean }).readyForQuery === true && !brokenHyperdriveClients.has(client)
}

function takeIdleHyperdriveClient(c: Context, key: string): Client | null {
  const idle = idleHyperdriveClients.get(c)?.get(key)
  while (idle?.length) {
    const client = idle.pop()!
    if (isReusableHyperdriveClient(client))
      return client
  }
  return null
}

function leaseHyperdriveClient(c: Context, key: string, client: Client, connect: () => Promise<Client>): Client {
  const lease: HyperdriveLease = { client, key, request: c, revoked: false }
  const handle = new Proxy(client, {
    get(target, prop) {
      if (lease.revoked && prop === 'query') {
        // Use after closeClient: never touch the Client another holder may now own.
        return async (...args: unknown[]) => {
          lease.detached ??= connect()
          const detached = await lease.detached
          return (detached.query as (...queryArgs: unknown[]) => unknown).apply(detached, args)
        }
      }
      // Methods run with the handle as `this`; Client has no ECMAScript #private fields and every
      // property read or write goes through these traps to the Client.
      return Reflect.get(target, prop, target)
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target)
    },
  })
  hyperdriveLeases.set(handle, lease)
  skipEndClients.add(handle)
  return handle
}

/** Hyperdrive handle closed: hand the Client back to this request's idle list when it is clean. */
function releaseHyperdriveLease(db: PgClient): boolean {
  const lease = hyperdriveLeases.get(db)
  if (!lease)
    return false
  if (lease.revoked)
    return true
  lease.revoked = true
  if (!isReusableHyperdriveClient(lease.client))
    return true
  let byKey = idleHyperdriveClients.get(lease.request)
  if (!byKey) {
    byKey = new Map()
    idleHyperdriveClients.set(lease.request, byKey)
  }
  const idle = byKey.get(lease.key) ?? []
  idle.push(lease.client)
  byKey.set(lease.key, idle)
  return true
}

/**
 * Postgres refuses new connections with 53300 when max_connections is reached. PostgREST queued
 * requests on its own fixed pool instead, so on a direct connection (no Hyperdrive or pooler in
 * front) back off and retry the checkout briefly rather than failing the request. The pool creates
 * a fresh Client per attempt, and `pool.query` checks out through `connect`, so both are covered.
 */
const TOO_MANY_CONNECTIONS_RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1000]

function isTooManyConnectionsError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '53300'
}

function retryPoolConnectOnTooManyConnections(pool: Pool) {
  if (typeof pool.connect !== 'function')
    return
  const rawConnect = pool.connect.bind(pool) as () => Promise<PoolClient>
  const connectWithRetry = async (): Promise<PoolClient> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await rawConnect()
      }
      catch (error) {
        const delay = TOO_MANY_CONNECTIONS_RETRY_DELAYS_MS[attempt]
        if (delay === undefined || !isTooManyConnectionsError(error))
          throw error
        await new Promise(resolve => setTimeout(resolve, delay))
      }
    }
  }
  pool.connect = ((callback?: (error: Error | undefined, client?: PoolClient, done?: (release?: boolean | Error) => void) => void) => {
    const result = connectWithRetry()
    if (!callback)
      return result
    result.then(client => callback(undefined, client, client.release.bind(client)), error => callback(error))
    return undefined
  }) as Pool['connect']
}

/** Drops one reference; true while other callers in the request still use the Pool. */
function releaseSharedPool(db: PgClient): boolean {
  const owner = sharedPoolKeys.get(db as Pool)
  if (!owner)
    return false
  const pools = sharedPoolsByRequest.get(owner.request)
  const entry = pools?.get(owner.key)
  if (!entry || entry.pool !== db)
    return false
  entry.refs--
  if (entry.refs > 0)
    return true
  pools!.delete(owner.key)
  sharedPoolKeys.delete(db as Pool)
  return false
}

export async function checkoutPgClient(pg: PgClient): Promise<PgQueryClient> {
  if (skipEndClients.has(pg) || pg instanceof StandaloneClient)
    return pg as Client
  const client = await (pg as Pool).connect()
  inheritPgAccessMode(pg, client)
  return client
}

export function isPgClientBroken(pg: PgClient | null | undefined): boolean {
  if (!pg)
    return false
  const lease = hyperdriveLeases.get(pg)
  return Boolean(lease && brokenHyperdriveClients.has(lease.client))
}

const ROLLBACKABLE_TRANSIENT_PG_SQLSTATES = new Set(['57014', '40P01'])
const ROLLBACKABLE_TRANSIENT_PG_MESSAGE_RE = /canceling statement due to (?:(?:statement|lock) timeout|conflict with recovery)|deadlock detected/i

function isRollbackableQueryTransientError(error: unknown): boolean {
  const code = readPgErrorCode(error)
  if (code && ROLLBACKABLE_TRANSIENT_PG_SQLSTATES.has(code))
    return true
  const message = readPgErrorCauseMessage(error)
  return Boolean(message && ROLLBACKABLE_TRANSIENT_PG_MESSAGE_RE.test(message))
}

/** True when a transient pg error indicates the underlying connection/session is broken rather than a cleanly rollbackable statement timeout or deadlock. */
export function isBrokenPgConnectionError(error: unknown): boolean {
  return isFreshPgClientRetryError(error) && !isRollbackableQueryTransientError(error)
}

export function releasePgClient(pg: PgClient | null | undefined, client: object | null | undefined, error?: boolean | Error): void {
  if (!pg || !client)
    return
  if (skipEndClients.has(pg)) {
    // A failed release may leave session state (an advisory lock): never reuse that connection.
    const lease = hyperdriveLeases.get(pg)
    if (error && lease)
      brokenHyperdriveClients.add(lease.client)
    return
  }
  if ('release' in client && typeof client.release === 'function')
    client.release(error)
}

const REPLICATION_LAG_THRESHOLD_SECONDS = 180
const REPLICATION_LAG_CACHE_TTL_SECONDS = 60
const REPLICATION_LAG_CACHE_TTL_MS = REPLICATION_LAG_CACHE_TTL_SECONDS * 1000

type ReplicationStatus = 'ok' | 'lagging' | 'unknown'
interface ChannelLookupResult { id: number, name: string, allow_device_self_set: boolean, public: boolean, owner_org: string }
// Bandwidth is unlimited on every plan: it is never a plan action.
export { buildPlanValidationExpression, type PlanAction } from '../plugin_runtime/utils/plan_sql.ts'
type ReadReplicaHyperdriveBinding = 'HYPERDRIVE_CAPGO_READ_EU'

interface ReplicationLagStatus {
  status: ReplicationStatus
  max_lag_seconds: number | null
}

interface ReplicationLagCacheEntry extends ReplicationLagStatus {
  expiresAt: number
}

const replicationLagMemoryCache = new Map<string, ReplicationLagCacheEntry>()
// Scoped per request: awaiting a lag probe started by another request can
// hang once that request's I/O context ends.
const replicationLagInflightByRequest = new WeakMap<Context, Map<string, Promise<ReplicationLagStatus>>>()

function getReplicationLagInflight(c: Context) {
  let inflight = replicationLagInflightByRequest.get(c)
  if (!inflight) {
    inflight = new Map()
    replicationLagInflightByRequest.set(c, inflight)
  }
  return inflight
}

// Only the EU replica is left: every other region reads it (their own
// replicas were retired once the KV plugin state served them).
const READ_REPLICA_ROUTES: { region: string, binding: ReadReplicaHyperdriveBinding }[] = [
  { region: 'EU', binding: 'HYPERDRIVE_CAPGO_READ_EU' },
]

export function selectOne(pgClient: PgClient) {
  // which doesn't work with Supabase pooler in transaction mode
  return selectOneQuery.run(pgClient)
}

function fixSupabaseHost(host: string): string {
  if (host.includes('postgres:postgres@supabase_db_')) {
    // Supabase adds a prefix to the hostname that breaks connection in local docker
    // e.g. "supabase_db_NAME:5432" -> "db:5432"
    const url = URL.parse(host)!
    url.hostname = url.hostname.split('_')[1]
    return url.href
  }
  return host
}

function getReplicationLagCacheKey(c: Context): string {
  return String(c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? 'unknown')
}

function getFreshReplicationLagMemoryEntry(cacheKey: string, now = Date.now()): ReplicationLagStatus | null {
  const cached = replicationLagMemoryCache.get(cacheKey)
  if (!cached)
    return null
  if (cached.expiresAt <= now) {
    replicationLagMemoryCache.delete(cacheKey)
    return null
  }
  return {
    status: cached.status,
    max_lag_seconds: cached.max_lag_seconds,
  }
}

function setReplicationLagMemoryEntry(cacheKey: string, status: ReplicationLagStatus, expiresAt = Date.now() + REPLICATION_LAG_CACHE_TTL_MS) {
  replicationLagMemoryCache.set(cacheKey, {
    ...status,
    expiresAt,
  })
}

/**
 * Query replication lag from the REPLICA database (logical subscriber and
 * physical standbys). Uses the existing pool - no new connections.
 */
async function queryReplicaLag(c: Context, pool: Pool): Promise<ReplicationLagStatus> {
  try {
    const row = await getReplicaLag.run(pool)
    const lagSeconds = replicationLagSecondsFromQueryRow(row)

    let status: ReplicationStatus = 'unknown'
    if (lagSeconds !== null) {
      status = lagSeconds > REPLICATION_LAG_THRESHOLD_SECONDS ? 'lagging' : 'ok'
    }

    cloudlog({ requestId: c.get('requestId'), message: 'Replica lag queried', status, lagSeconds })

    return {
      status,
      max_lag_seconds: lagSeconds,
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error querying replica lag', error })
    return {
      status: 'unknown',
      max_lag_seconds: null,
    }
  }
}

async function getCachedReplicaLag(c: Context, pool: Pool): Promise<ReplicationLagStatus> {
  const cacheKey = getReplicationLagCacheKey(c)
  const replicationLagInflight = getReplicationLagInflight(c)
  const memoryEntry = getFreshReplicationLagMemoryEntry(cacheKey)
  if (memoryEntry)
    return memoryEntry

  const existingQuery = replicationLagInflight.get(cacheKey)
  if (existingQuery)
    return existingQuery

  const cacheHelper = new CacheHelper(c)
  const cacheRequest = cacheHelper.buildRequest('/cache/replication-lag', { source: cacheKey })
  const cachedEntry = await cacheHelper.matchJson<ReplicationLagCacheEntry>(cacheRequest)

  if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
    const cachedStatus = {
      status: cachedEntry.status,
      max_lag_seconds: cachedEntry.max_lag_seconds,
    }
    setReplicationLagMemoryEntry(cacheKey, cachedStatus, cachedEntry.expiresAt)
    return cachedStatus
  }

  const existingQueryAfterCache = replicationLagInflight.get(cacheKey)
  if (existingQueryAfterCache)
    return existingQueryAfterCache

  const query = queryReplicaLag(c, pool)
    .then(async (status) => {
      const expiresAt = Date.now() + REPLICATION_LAG_CACHE_TTL_MS
      setReplicationLagMemoryEntry(cacheKey, status, expiresAt)
      await cacheHelper.putJson(cacheRequest, { ...status, expiresAt }, REPLICATION_LAG_CACHE_TTL_SECONDS)
      return status
    })
    .finally(() => {
      replicationLagInflight.delete(cacheKey)
    })

  replicationLagInflight.set(cacheKey, query)
  return query
}

/**
 * Set replication lag headers on hot plugin responses using a 60-second cache.
 */
export async function setReplicationLagHeader(c: Context, pool: Pool): Promise<void> {
  const status = await getCachedReplicaLag(c, pool)
  safeSetResponseHeader(c, 'X-Replication-Lag', status.status)
  if (status.max_lag_seconds !== null) {
    safeSetResponseHeader(c, 'X-Replication-Lag-Seconds', String(Math.round(status.max_lag_seconds)))
  }
}

/**
 * Best-effort response header setter.
 *
 * In Cloudflare Workers, we sometimes run background tasks via `waitUntil()`
 * after the response has started streaming. Hono's `c.header()` clones the
 * Response and reuses the body stream; if the stream is already used/locked
 * this can throw (e.g. "ReadableStream is disturbed").
 */
function safeSetResponseHeader(c: Context, name: string, value: string): void {
  try {
    const res = c.res
    if (res?.bodyUsed)
      return
    const body = res?.body as unknown as { locked?: boolean } | null
    if (body?.locked)
      return
  }
  catch {
    return
  }

  try {
    c.header(name, value)
  }
  catch {
    // Best-effort only: avoid crashing background tasks due to header mutation.
  }
}

/**
 * Store the selected DB source in the context (for logging) and try to also
 * expose it via a response header when still safe to mutate headers.
 */
function setDatabaseSource(c: Context, source: string): void {
  try {
    c.set('databaseSource', source)
  }
  catch {
    // Ignore: mostly useful for logging in request-scoped context.
  }
  safeSetResponseHeader(c, 'X-Database-Source', source)
}

function getReadOnlyDatabaseURL(c: Context, dbRegion: string | undefined): string | null {
  // A region without a replica of its own (every region but EU) reads the
  // EU one rather than the primary.
  const selectedRoute = READ_REPLICA_ROUTES.find(route => route.region === dbRegion && c.env[route.binding])
    ?? (dbRegion ? READ_REPLICA_ROUTES.find(route => route.region === 'EU' && c.env[route.binding]) : undefined)
  if (!selectedRoute)
    return null

  setDatabaseSource(c, selectedRoute.binding)
  cloudlog({ requestId: c.get('requestId'), message: `Using ${selectedRoute.binding} for read-only` })
  return c.env[selectedRoute.binding].connectionString
}

function isLocalWorkerEnv(c: Context): boolean {
  return existInEnv(c, 'ENV_NAME') && getEnv(c, 'ENV_NAME').endsWith('-local')
}

function getLocalReadOnlyDatabaseURL(c: Context): string | null {
  if (!isLocalWorkerEnv(c) || !existInEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL'))
    return null

  setDatabaseSource(c, 'local_read_replica')
  cloudlog({ requestId: c.get('requestId'), message: 'Using LOCAL_READ_REPLICA_SUPABASE_DB_URL for read-only' })
  return fixSupabaseHost(getEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL'))
}

export function getDatabaseURL(c: Context, readOnly = false): string {
  const dbRegion = getClientDbRegionSB(c)

  // For read-only queries, use region to avoid Network latency
  if (readOnly) {
    const readOnlyDatabaseURL = getReadOnlyDatabaseURL(c, dbRegion)
    if (readOnlyDatabaseURL)
      return readOnlyDatabaseURL

    const localReadOnlyDatabaseURL = getLocalReadOnlyDatabaseURL(c)
    if (localReadOnlyDatabaseURL)
      return localReadOnlyDatabaseURL
  }

  if (readOnly && shouldRequireReadReplica(c)) {
    cloudlog({ requestId: c.get('requestId'), message: 'Read replica is required for this endpoint' })
    throw new Error('Read replica is required for this endpoint')
  }

  if (c.env.HYPERDRIVE_CAPGO_DIRECT_EU && !shouldSkipDirectHyperdriveFallback(c)) {
    setDatabaseSource(c, 'HYPERDRIVE_CAPGO_DIRECT_EU')
    cloudlog({ requestId: c.get('requestId'), message: `Using HYPERDRIVE_CAPGO_DIRECT_EU for ${readOnly ? 'read-only' : 'read-write'}` })
    return c.env.HYPERDRIVE_CAPGO_DIRECT_EU.connectionString
  }

  if (c.env.HYPERDRIVE_CAPGO_DIRECT_EU) {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping HYPERDRIVE_CAPGO_DIRECT_EU fallback for this endpoint' })
  }

  // Main DB write poller EU region in supabase
  if (existInEnv(c, 'MAIN_SUPABASE_DB_URL')) {
    setDatabaseSource(c, 'sb_pooler_main')
    cloudlog({ requestId: c.get('requestId'), message: 'Using MAIN_SUPABASE_DB_URL for read-write' })
    return getEnv(c, 'MAIN_SUPABASE_DB_URL')
  }

  // Default Supabase direct connection used for testing or if no other option is available
  setDatabaseSource(c, 'direct')
  cloudlog({ requestId: c.get('requestId'), message: 'Using Direct Supabase for read-write' })
  return fixSupabaseHost(getEnv(c, 'SUPABASE_DB_URL'))
}

/** True when dbUrl is one of this Worker's Hyperdrive binding connection strings. */
function isHyperdriveConnectionString(c: Context, dbUrl: string): boolean {
  const env = c.env as Record<string, { connectionString?: string } | undefined> | undefined
  if (!env)
    return false
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('HYPERDRIVE_') || !value?.connectionString)
      continue
    if (value.connectionString === dbUrl)
      return true
  }
  return false
}

/** Background snapshot builders must explicitly select EU, regardless of ingress.
 * Only an explicit local test replica URL may replace the EU binding. */
export function getEUReadReplicaDatabaseURL(c: Context): string {
  const binding = c.env?.HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU?.connectionString
  if (binding) {
    setDatabaseSource(c, 'HYPERDRIVE_CAPGO_READ_PLUGIN_STATE_EU')
    return binding
  }
  const local = getLocalReadOnlyDatabaseURL(c)
  if (local)
    return local
  throw new Error('EU read replica is required for plugin state source reads')
}

/**
 * Create a DB client for this request.
 *
 * Hyperdrive connection lifecycle (explicit Cloudflare contract):
 * @see https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/
 * - New `Client` inside each request. Never create/cache Client/Pool in global scope.
 * - `await client.connect()`, then query.
 * - Do **not** call `client.end()` / `pool.end()`: Workers-to-Hyperdrive connections
 *   are automatically cleaned up when the request ends.
 * - Exception: inside a Durable Object (`DoRequestScope`) nothing ends the request, so
 *   the scope ends every Hyperdrive Client in `settle()`.
 *
 * Non-Hyperdrive (local/direct/pooler): `Pool` + explicit `closeClient`/`end()`.
 */
export async function getPgClient(c: Context, access: boolean | 'eu-replica' = false): Promise<PgClient> {
  const readOnly = access !== false
  const dbUrl = access === 'eu-replica' ? getEUReadReplicaDatabaseURL(c) : getDatabaseURL(c, readOnly)
  const requestId = c.get('requestId')
  const appName = c.res.headers.get('X-Worker-Source') ?? 'unknown source'
  const dbName = String(c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? 'unknown source')
  cloudlog({ requestId, message: 'SUPABASE_DB_URL selected', dbName, appName, readOnly })

  const readOnlyOptions = readOnlyStartupOptions(dbName, readOnly)
  const isWorkerd = getRuntimeKey() === 'workerd'
  // Match on the actual connection string so the Hyperdrive Client contract cannot
  // silently become Pool+end() if c.set is missed.
  const sharedPoolKey = `${readOnly ? 'ro' : 'rw'}|${appName}-${dbName}|${dbUrl}`
  if (isWorkerd && isHyperdriveConnectionString(c, dbUrl)) {
    const connect = async () => {
      const client = new Client({
        connectionString: dbUrl,
        application_name: `${appName}-${dbName}`,
        connectionTimeoutMillis: 10000,
        options: readOnlyOptions,
      })
      // Inside a Durable Object no request end closes the socket, so the DO's
      // scope ends the Client after its background work. No-op in a normal request.
      getDoRequestScope(c)?.onEnd(() => endHyperdriveClientOnce(client))
      client.on('error', (err: Error) => {
        brokenHyperdriveClients.add(client)
        cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
      })
      client.on('end', () => brokenHyperdriveClients.add(client))
      await client.connect()
      skipEndClients.add(client)
      return setPgAccessMode(client, readOnly)
    }
    const client = takeIdleHyperdriveClient(c, sharedPoolKey) ?? await connect()
    return setPgAccessMode(leaseHyperdriveClient(c, sharedPoolKey, client, connect), readOnly)
  }

  if (!isWorkerd) {
    const shared = acquireSharedPool(c, sharedPoolKey)
    if (shared)
      return shared
  }

  const pool = new Pool({
    connectionString: dbUrl,
    max: isWorkerd ? 1 : 4,
    application_name: `${appName}-${dbName}`,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 10000,
    maxLifetimeSeconds: 30 * 60,
    options: readOnlyOptions,
  })

  // Hook to log when connections are removed from the pool
  pool.on('remove', () => {
    cloudlog({ requestId, message: 'PG Connection Removed from Pool' })
  })

  pool.on('error', (err: Error) => {
    cloudlogErr({ requestId, message: 'PG Pool Error', databaseSource: dbName, error: serializePostgresError(err) })
  })

  // Attribute a broken connection to the active request only while it owns the lease.
  const checkedOut = new WeakSet<object>()
  pool.on('acquire', client => checkedOut.add(client))
  pool.on('release', (_err, client) => checkedOut.delete(client))
  pool.on('connect', (client) => {
    client.on('error', (err: Error) => {
      if (checkedOut.has(client))
        cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
    })
  })

  const modedPool = setPgAccessMode(pool, readOnly)
  if (!isWorkerd) {
    retryPoolConnectOnTooManyConnections(pool)
    registerSharedPool(c, sharedPoolKey, modedPool)
  }
  return modedPool
}

// Transactions must run on one checked-out connection: BEGIN/COMMIT issued on
// the Pool itself can land on different connections and leave one idle in
// transaction, holding row locks until the server kills it.
// Structural typing: Pool/Client query overloads and local transaction client
// interfaces are not assignable to Pick<PgQueryClient, 'query'>.
export async function beginWriteTransaction(client: { query: (queryText: string, values?: unknown[]) => Promise<unknown> }): Promise<void> {
  await client.query(BEGIN_WRITE_TRANSACTION_SQL)
}

// One pipeline: BEGIN plus the timeouts, and any trusted setup that must
// share that round trip. appendSql is server-built SQL, never a console filter.
export function transactionBeginSql(accessMode: 'read only' | 'read write', appendSql?: string): string {
  const begin = accessMode === 'read only' ? 'BEGIN READ ONLY' : 'BEGIN READ WRITE'
  const statement = `${begin}; SET LOCAL statement_timeout = 10000; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`
  if (!appendSql)
    return statement
  return `${statement}; ${appendSql}`
}

export async function withPgTransaction<T>(
  pgPool: PgClient,
  run: (client: PgQueryClient) => Promise<T>,
  options?: { appendSql?: string, onRollback?: () => void },
): Promise<T> {
  const client = await checkoutPgClient(pgPool)
  let releaseError: Error | boolean | undefined
  try {
    // Bound the transaction on the same round trip as BEGIN so an abandoned
    // request cannot pin the Hyperdrive origin connection with no timeout.
    // BEGIN stays inside this try: appended setup can fail after the
    // transaction is open, and that failure has to roll it back.
    const accessMode = getPgAccessMode(pgPool) === 'read only' ? 'read only' : 'read write'
    try {
      await client.query(transactionBeginSql(accessMode, options?.appendSql))
      const result = await run(client)
      await client.query('COMMIT')
      return result
    }
    catch (error) {
      if (isBrokenPgConnectionError(error))
        releaseError = error instanceof Error ? error : true
      try {
        await client.query('ROLLBACK')
        if (!releaseError)
          options?.onRollback?.()
      }
      catch (rollbackError) {
        releaseError ??= rollbackError instanceof Error ? rollbackError : true
      }
      throw error
    }
  }
  finally {
    releasePgClient(pgPool, client, releaseError)
  }
}

const capgoPgQueryLogger = new CapgoPgQueryLogger()

export function getPgExecutor(db: PgClient | PgQueryClient, options?: { logger?: boolean }) {
  // Keep SQL logging on by default for API/trigger diagnostics.
  // Plugin hot paths pass `{ logger: false }` to avoid per-request log CPU/volume.
  const enableLogger = options?.logger ?? true
  return pgExecutor(db, enableLogger ? capgoPgQueryLogger : undefined)
}

// Keep the original driver cause, not just a legacy query wrapper.
export function logPgError(c: Context, functionName: string, error: unknown) {
  cloudlogErr({
    requestId: c.get('requestId'),
    message: `${functionName} - PostgreSQL Error`,
    databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? 'unknown',
    error: serializePostgresError(error),
  })
}

export function closeClient(c: Context, db: PgClient) {
  // Hyperdrive: do not end() — connection-lifecycle docs say GC cleans the edge hop.
  // https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/
  // In a Durable Object, DoRequestScope.settle() ends it instead.
  if (skipEndClients.has(db)) {
    releaseHyperdriveLease(db)
    return
  }
  // Another helper in this request still uses the shared Pool.
  if (releaseSharedPool(db))
    return

  // Non-Hyperdrive Pool: must end() or we leak sockets (the old workerd sawtooth).
  // backgroundTask defers end() to waitUntil, so it never adds request latency.
  return backgroundTask(c, Promise.resolve(db.end()).catch((error: unknown) => {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'PG client end failed',
      error: serializePostgresError(error),
    })
  }))
}

/**
 * Close a DB client immediately and await socket teardown before long non-DB
 * I/O (such as outbound webhook HTTP fetches inside a Durable Object).
 *
 * Inside a `DoRequestScope` on Hyperdrive, this revokes the lease, removes the
 * client from the request's idle pool, and awaits `client.end()` once so
 * `scope.settle()` does not double-end it. Outside a `DoRequestScope` on
 * Hyperdrive (normal Worker requests), Cloudflare owns edge teardown so this
 * releases the lease without calling `.end()`.
 */
export async function closeClientNow(c: Context, db: PgClient): Promise<void> {
  if (skipEndClients.has(db)) {
    if (!getDoRequestScope(c)) {
      releaseHyperdriveLease(db)
      return
    }
    const lease = hyperdriveLeases.get(db)
    if (lease) {
      lease.revoked = true
      removeIdleHyperdriveClient(lease.request, lease.key, lease.client)
      try {
        await endHyperdriveClientOnce(lease.client)
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'PG client end failed',
          error: serializePostgresError(error),
        })
      }
      if (lease.detached) {
        try {
          const detached = await lease.detached
          await endHyperdriveClientOnce(detached)
        }
        catch (error) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'PG client end failed',
            error: serializePostgresError(error),
          })
        }
      }
      return
    }
    try {
      await endHyperdriveClientOnce(db as Client)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'PG client end failed',
        error: serializePostgresError(error),
      })
    }
    return
  }

  if (releaseSharedPool(db))
    return

  try {
    await Promise.resolve(db.end())
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'PG client end failed',
      error: serializePostgresError(error),
    })
  }
}

export function requestInfosChannelDevicePostgres(
  c: Context,
  app_id: string,
  device_id: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'device', deviceId: device_id }, false, includeMetadata, includeManifest)
}

export async function getEffectiveDeviceChannelNamePostgres(
  c: Context,
  app_id: string,
  device_id: string,
  fallbackChannelName: string | null | undefined,
  platform: string,
  hasChannelDeviceOverrides: boolean,
  pgDb: ReturnType<typeof getPgExecutor>,
) {
  const fallback = typeof fallbackChannelName === 'string' && fallbackChannelName.trim() !== ''
    ? fallbackChannelName.trim()
    : null


  const getChannelById = async (channelId: number) => {
    const channel = await getEffectiveChannelById.run(pgDb, { appId: app_id, channelId, platform })
    return channel?.name ? channel : null
  }

  if (isChannelSelfStoreEnabled(c as any)) {
    const storedOverride = await getChannelSelfOverride(c as any, app_id, device_id.toLowerCase())
    if (storedOverride?.channel_id.id) {
      const channel = await getChannelById(storedOverride.channel_id.id)
      if (channel?.name)
        return channel
    }
  }

  if (hasChannelDeviceOverrides) {
    const channel = await getEffectiveOverrideChannel.run(pgDb, { deviceId: device_id, appId: app_id })
    if (channel?.name)
      return channel
  }
  const getChannelByName = async (channelName: string | null) => {
    const channel = channelName
      ? await getEffectiveChannelByName.run(pgDb, { appId: app_id, channelName, platform })
      : await getEffectivePublicChannel.run(pgDb, { appId: app_id, platform })
    return channel?.name ? channel : null
  }

  if (fallback) {
    const channelName = await getChannelByName(fallback)
    if (channelName)
      return channelName
  }

  return getChannelByName(null)
}

export function requestInfosChannelByIdPostgres(
  c: Context,
  app_id: string,
  channelId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'id', channelId }, false, includeMetadata, includeManifest)
}

export function requestInfosChannelPostgres(
  c: Context,
  platform: string,
  app_id: string,
  defaultChannel: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'default', platform, name: defaultChannel }, false, includeMetadata, includeManifest)
}

export function requestManifestEntriesPostgres(
  c: Context,
  versionId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
) {
  cloudlog({ requestId: c.get('requestId'), message: 'rollout manifest Query:', versionId })
  return getVersionManifestRows.run(pgDb, { versionId })
    .then(rows => completeVersionManifest(rows.map(row => ({ ...row, s3_path: row.s3_path ?? '' }))))
}

export function requestInfosChannelByIdPostgresRollout(
  c: Context,
  app_id: string,
  channelId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'id', channelId }, true, includeMetadata)
}

export function requestInfosChannelDevicePostgresRollout(
  c: Context,
  app_id: string,
  device_id: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'device', deviceId: device_id }, true, includeMetadata)
}

export function requestInfosChannelPostgresRollout(
  c: Context,
  platform: string,
  app_id: string,
  defaultChannel: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeMetadata = false,
) {
  return readChannel(pgDb, app_id, { kind: 'default', platform, name: defaultChannel }, true, includeMetadata)
}

async function resolveRolloutChannelDataPostgres(
  c: Context,
  channelData: any,
  appId: string,
  deviceId: string,
  currentVersionName: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeManifest: boolean,
) {
  if (!channelData)
    return channelData

  const stableVersion = channelData.version
  const rolloutVersion = channelData.rolloutVersion
  let selectedVersion = stableVersion

  if (rolloutVersion?.id && channelData.channels?.rollout_version) {
    const decision = resolveRolloutDecision({
      appId,
      channelId: channelData.channels.id,
      currentVersionName,
      deviceId,
      rolloutEnabled: channelData.channels.rollout_enabled,
      rolloutId: channelData.channels.rollout_id,
      rolloutPausedAt: channelData.channels.rollout_paused_at,
      rolloutPercentageBps: channelData.channels.rollout_percentage_bps,
      rolloutVersionId: rolloutVersion.id,
      rolloutVersionName: rolloutVersion.name,
    })

    if (decision.selected)
      selectedVersion = rolloutVersion

    cloudlog({ requestId: c.get('requestId'), message: 'rollout decision', appId, channelId: channelData.channels.id, selected: decision.selected, reason: decision.reason, bucketBps: decision.bucketBps, percentageBps: decision.percentageBps })
  }

  const manifestEntries = includeManifest && selectedVersion?.manifest_count > 0
    ? await requestManifestEntriesPostgres(c, selectedVersion.id, pgDb)
    : []

  return {
    ...channelData,
    version: selectedVersion,
    manifestEntries,
  }
}

interface RequestInfosPostgresOptions {
  c: Context
  platform: string
  app_id: string
  device_id: string
  defaultChannel: string
  pgDb: ReturnType<typeof getPgExecutor>
  channelDeviceCount?: number | null
  manifestBundleCount?: number | null
  rolloutChannelCount?: number | null
  rolloutPausedVersionNames?: string[] | null
  currentVersionName: string
  includeMetadata?: boolean
  channelSelfOverrideChannelId?: number | null
}

export function requestInfosPostgres(options: RequestInfosPostgresOptions) {
  const {
    c,
    platform,
    app_id,
    device_id,
    defaultChannel,
    pgDb,
    channelDeviceCount,
    manifestBundleCount,
    rolloutChannelCount,
    rolloutPausedVersionNames,
    currentVersionName,
    includeMetadata = false,
    channelSelfOverrideChannelId,
  } = options
  const shouldQueryChannelOverride = channelDeviceCount === undefined || channelDeviceCount === null ? true : channelDeviceCount > 0
  const shouldFetchManifest = manifestBundleCount === undefined || manifestBundleCount === null ? true : manifestBundleCount > 0
  const isPausedRolloutVersion = Array.isArray(rolloutPausedVersionNames) && rolloutPausedVersionNames.includes(currentVersionName)
  const shouldUseRolloutPath = (rolloutChannelCount ?? 0) > 0 || isPausedRolloutVersion

  if (!shouldUseRolloutPath) {
    let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgres> | ReturnType<typeof requestInfosChannelDevicePostgres> | Promise<null>

    if (typeof channelSelfOverrideChannelId === 'number') {
      channelDevice = requestInfosChannelByIdPostgres(c, app_id, channelSelfOverrideChannelId, pgDb, shouldFetchManifest, includeMetadata)
    }
    else if (shouldQueryChannelOverride) {
      channelDevice = requestInfosChannelDevicePostgres(c, app_id, device_id, pgDb, shouldFetchManifest, includeMetadata)
    }
    else {
      cloudlog({ requestId: c.get('requestId'), message: 'Skipping channel device override query' })
      channelDevice = Promise.resolve(null)
    }
    const channel = requestInfosChannelPostgres(c, platform, app_id, defaultChannel, pgDb, shouldFetchManifest, includeMetadata)

    return Promise.all([channelDevice, channel])
      .then(([channelOverride, channelData]) => ({ channelData, channelOverride }))
      .catch((e) => {
        logPgError(c, 'requestInfosPostgres', e)
        throw e
      })
  }

  let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgresRollout> | ReturnType<typeof requestInfosChannelDevicePostgresRollout> | Promise<null>
  if (typeof channelSelfOverrideChannelId === 'number') {
    channelDevice = requestInfosChannelByIdPostgresRollout(c, app_id, channelSelfOverrideChannelId, pgDb, includeMetadata)
  }
  else if (shouldQueryChannelOverride) {
    channelDevice = requestInfosChannelDevicePostgresRollout(c, app_id, device_id, pgDb, includeMetadata)
  }
  else {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping channel device override rollout query' })
    channelDevice = Promise.resolve(null)
  }
  const channel = requestInfosChannelPostgresRollout(c, platform, app_id, defaultChannel, pgDb, includeMetadata)

  return Promise.all([channelDevice, channel])
    .then(async ([channelOverride, channelData]) => {
      const resolvedChannelOverride = await resolveRolloutChannelDataPostgres(c, channelOverride, app_id, device_id, currentVersionName, pgDb, shouldFetchManifest)
      const resolvedChannelData = resolvedChannelOverride
        ? channelData
        : await resolveRolloutChannelDataPostgres(c, channelData, app_id, device_id, currentVersionName, pgDb, shouldFetchManifest)
      return { channelOverride: resolvedChannelOverride, channelData: resolvedChannelData }
    })
    .catch((e) => {
      logPgError(c, 'requestInfosPostgres', e)
      throw e
    })
}

export interface AppOwnerPostgresResult {
  owner_org: string
  orgs: { created_by: string, id: string, management_email: string }
  plan_valid: boolean
  channel_device_count: number
  manifest_bundle_count: number
  rollout_channel_count: number
  rollout_paused_version_names: string[]
  expose_metadata: boolean
  allow_device_custom_id: boolean
  block_provider_infra_requests: boolean
  device_data_collection: unknown
}

export async function getAppOwnerPostgres(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  actions: PlanAction[] = [],
): Promise<AppOwnerPostgresResult | null> {
  try {
    if (actions.length === 0)
      return null
    const appOwner = (await getAppOwner.run(pgDb, {
      checkMau: actions.includes('mau'),
      checkStorage: actions.includes('storage'),
      appId,
    })) as AppOwnerPostgresResult | null

    if (!appOwner)
      return null

    if (!appOwner.orgs?.id || !appOwner.orgs.created_by || !appOwner.orgs.management_email) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'App owner org missing on read replica; preserving cloud app classification from apps row',
        appId,
        ownerOrg: appOwner.owner_org,
      })
      return {
        ...appOwner,
        orgs: {
          created_by: appOwner.orgs?.created_by ?? '',
          id: appOwner.owner_org,
          management_email: appOwner.orgs?.management_email ?? '',
        },
      }
    }

    return appOwner as AppOwnerPostgresResult
  }
  catch (e: unknown) {
    logPgError(c, 'getAppOwnerPostgres', e)
    return null
  }
}

export type AppBlockProviderInfraRequestsLookup
  = | { status: 'found', blockProviderInfraRequests: boolean }
    | { status: 'missing' }
    | { status: 'error' }

export async function getAppBlockProviderInfraRequestsPostgres(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<AppBlockProviderInfraRequestsLookup> {
  try {
    const app = await getAppBlockProviderInfraRequests.run(pgDb, { appId })

    if (!app)
      return { status: 'missing' }

    return { status: 'found', blockProviderInfraRequests: app.block_provider_infra_requests }
  }
  catch (e: unknown) {
    logPgError(c, 'getAppBlockProviderInfraRequestsPostgres', e)
    return { status: 'error' }
  }
}

export async function getAppVersionPostgres(
  c: Context,
  appId: string,
  versionName: string,
  allowedDeleted: boolean | undefined,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ id: number, owner_org: string } | null> {
  try {
    const appVersion = allowedDeleted === undefined
      ? await getAppVersion.run(pgDb, { appId, versionName })
      : await getAppVersionByDeleted.run(pgDb, { appId, versionName, allowedDeleted })
    return appVersion ?? null
  }
  catch (e: unknown) {
    logPgError(c, 'getAppVersionPostgres', e)
    return null
  }
}

export async function getAppVersionsByAppIdPg(
  c: Context,
  appId: string,
  versionName: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  actions: PlanAction[] = [],
): Promise<{ id: number, owner_org: string, name: string, plan_valid: boolean }[]> {
  try {
    if (actions.length === 0)
      return []
    return await getAppVersionsWithPlan.run(pgDb, {
      checkMau: actions.includes('mau'),
      checkStorage: actions.includes('storage'),
      appId,
      versionName,
    })
  }
  catch (e: unknown) {
    logPgError(c, 'getAppVersionsByAppIdPg', e)
    return []
  }
}

export async function getChannelDeviceOverridePg(
  c: Context,
  appId: string,
  deviceId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ app_id: string, device_id: string, channel_id: { id: number, allow_device_self_set: boolean, name: string } } | null> {
  try {
    const result = await getChannelDeviceOverride.run(pgDb, { appId, deviceId })

    if (!result)
      return null

    // If channel_devices exists but channel doesn't, return null (orphaned record)
    if (!result.channel_id || result.allow_device_self_set === null || !result.name)
      return null

    return {
      app_id: result.app_id,
      device_id: result.device_id,
      channel_id: {
        id: result.channel_id,
        allow_device_self_set: result.allow_device_self_set!,
        name: result.name,
      },
    }
  }
  catch (e: unknown) {
    logPgError(c, 'getChannelDeviceOverridePg', e)
    return null
  }
}

async function getChannelByPg(
  c: Context,
  appId: string,
  filter: { name: string } | { id: number },
  pgDb: ReturnType<typeof getPgExecutor>,
  logName: string,
): Promise<ChannelLookupResult | null> {
  try {
    const channel = 'name' in filter
      ? await getChannelByName.run(pgDb, { appId, channelName: filter.name })
      : await getChannelById.run(pgDb, { appId, channelId: filter.id })
    return channel ?? null
  }
  catch (e: unknown) {
    logPgError(c, logName, e)
    return null
  }
}

export async function getChannelByNamePg(
  c: Context,
  appId: string,
  channelName: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, { name: channelName }, pgDb, 'getChannelByNamePg')
}

export async function getChannelByIdPg(
  c: Context,
  appId: string,
  channelId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, { id: channelId }, pgDb, 'getChannelByIdPg')
}

export async function getMainChannelsPg(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ name: string, ios: boolean, android: boolean, electron: boolean }[]> {
  try {
    return await listMainChannels.run(pgDb, { appId })
  }
  catch (e: unknown) {
    logPgError(c, 'getMainChannelsPg', e)
    return []
  }
}

export async function deleteChannelDevicePg(
  c: Context,
  appId: string,
  deviceId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<boolean> {
  try {
    await deleteChannelDevice.run(pgDb, { appId, deviceId })
    return true
  }
  catch (e: unknown) {
    logPgError(c, 'deleteChannelDevicePg', e)
    return false
  }
}

export async function upsertChannelDevicePg(
  c: Context,
  data: { device_id: string, channel_id: number, app_id: string, owner_org: string },
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<boolean> {
  try {
    // Only self-set overrides expire after 90 days without a refresh.
    await upsertChannelDevice.run(pgDb, {
      deviceId: data.device_id,
      channelId: data.channel_id,
      appId: data.app_id,
      ownerOrg: data.owner_org,
      updatedAt: new Date().toISOString(),
    })
    return true
  }
  catch (e: unknown) {
    logPgError(c, 'upsertChannelDevicePg', e)
    return false
  }
}

export async function getChannelsPg(
  c: Context,
  appId: string,
  condition: { defaultChannel?: string } | { public: boolean },
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ id: number, name: string, ios: boolean, android: boolean, electron: boolean, public: boolean }[]> {
  try {
    if ('defaultChannel' in condition && condition.defaultChannel) {
      const channel = await listChannelsByName.run(pgDb, { appId, channelName: condition.defaultChannel })
      return channel ? [channel] : []
    }
    if ('public' in condition) {
      return await listChannelsByPublic.run(pgDb, { appId, isPublic: condition.public })
    }
    return await listChannelsByApp.run(pgDb, { appId })
  }
  catch (e: unknown) {
    logPgError(c, 'getChannelsPg', e)
    return []
  }
}

export async function getCompatibleChannelsPg(
  c: Context,
  appId: string,
  platform: 'ios' | 'android' | 'electron',
  isEmulator: boolean,
  isProd: boolean,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ id: number, name: string, allow_device_self_set: boolean, allow_emulator: boolean, allow_device: boolean, allow_dev: boolean, allow_prod: boolean, ios: boolean, android: boolean, electron: boolean, public: boolean }[]> {
  try {
    return await listCompatibleChannels.run(pgDb, {
      appId,
      isEmulator,
      isProd,
      platform,
    })
  }
  catch (e: unknown) {
    logPgError(c, 'getCompatibleChannelsPg', e)
    return []
  }
}
