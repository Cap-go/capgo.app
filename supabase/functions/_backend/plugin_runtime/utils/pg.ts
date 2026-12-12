import type { ReyloRows } from '../reylo.generated.ts'
import { buildPlanValidationExpression, type PlanAction } from './plan_sql.ts'
import type { SQL } from './pg_sql.ts'
import { sql } from './pg_sql.ts'
import { pgExecutor } from './pg_executor.ts'
import { defaultFilter, ownerSql, platformFilter, readChannel } from './pluginStateSelects.ts'
import { isRestrictedServingPolicy } from './servingRegions.ts'
import { requestServingPolicy } from './servingPolicyAdmission.ts'
import { quickError } from './hono.ts'
import type { Context } from 'hono'
import type { ServingRegion } from './servingRegions.ts'
import { getRuntimeKey } from 'hono/adapter'
// @ts-types="npm:@types/pg"
import { Client, Pool } from 'pg'
import { backgroundTask, existInEnv, getEnv } from '../utils/utils.ts'
import { CacheHelper } from './cache.ts'
import { getChannelSelfOverride, isChannelSelfStoreEnabled, shouldReadChannelSelfOverrideForPluginVersion } from './channelSelfStore.ts'
import { getClientDbRegionSB } from './geolocation.ts'
import { freshQueryArgs } from './hyperdriveFreshRead.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { isDatabaseOriginError, isReadOnlyPgConnectionRetryError } from './pg_errors.ts'
import { inheritPgAccessMode, readOnlyStartupOptions, setPgAccessMode } from './pg_transaction_mode.ts'
import { serializePostgresError, serializePostgresLogValue } from './postgres_error.ts'
import { isPluginStateMiss, PluginStateMiss, pluginStateQueriesFor } from './pluginStateRegistry.ts'
import { isPluginStateServed, isPluginStateStrict, readsUseEUReplica } from './pluginStateSwitch.ts'
import { resolveRolloutDecision } from './rollout.ts'
import type { ReplicationLagStatus, ReplicationStatus } from './replicaFreshness.ts'
import { getFreshReplicationLagMemoryEntry, getReplicationLagCacheKey, isReplicaMeasuredCurrent, isReplicaTooFarBehind, REPLICA_LAG_QUERY, replicationLagSecondsFromQueryRow, REPLICATION_LAG_CACHE_TTL_SECONDS, replicationLagCacheRequest, setReplicationLagMemoryEntry } from './replicaFreshness.ts'
import { shouldSkipDirectHyperdriveFallback } from './supabase_write_guard.ts'
import { getCachedChannelLookup, updatesCacheTags } from './updatesEdgeCache.ts'
import type { VersionManifestRow } from './version_manifest_sql.ts'
import { completeVersionManifest, versionManifestRowsSql } from './version_manifest_sql.ts'

/**
 * Plugin PG client handle. On Hyperdrive (workerd) this is a per-request `Client`;
 * elsewhere it is a short-lived `Pool`.
 *
 * @see https://developers.cloudflare.com/hyperdrive/get-started/
 * @see https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/
 */
export type PluginPgClient = Client | Pool

function pgAbortRace<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  if (signal.aborted)
    return Promise.reject(Object.assign(new Error('request aborted'), { name: 'AbortError' }))

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled)
        return
      settled = true
      signal.removeEventListener('abort', onAbort)
      reject(Object.assign(new Error('request aborted'), { name: 'AbortError' }))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * `pg` 8.22 does not take `AbortSignal` on `Client` or `Pool` constructors or on `query`
 * (verified in node_modules/pg). Race read only Hyperdrive queries with request.signal
 * so disconnect can drop replica work early without cancelling connect or close paths.
 */
/** Read replica clients only. Pass `true` when the underlying handle is Hyperdrive (must skip `.end()`). */
export function wrapPluginReadOnlyClientForRequestSignal(
  db: PluginPgClient,
  signal: AbortSignal,
  underlyingSkipsEnd: boolean,
): PluginPgClient {
  const orig = db.query.bind(db) as (...args: unknown[]) => Promise<unknown>
  const wrapped = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (...args: unknown[]) => {
          if (signal.aborted)
            return Promise.reject(Object.assign(new Error('request aborted'), { name: 'AbortError' }))
          return pgAbortRace(signal, orig(...args) as Promise<unknown>)
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  }) as PluginPgClient
  if (underlyingSkipsEnd)
    skipEndClients.add(wrapped)
  const source = pgClientSources.get(db)
  if (source !== undefined)
    pgClientSources.set(wrapped, source)
  return wrapped
}

/** Hyperdrive owns Worker↔origin cleanup; do not call `.end()` on these clients. */
const skipEndClients = new WeakSet<object>()

/**
 * Database source each client connected to. A request can open several clients
 * whose route selection differs (EU fallback on one side of a lag figure's
 * expiry), so a lag probe is keyed by its own client, not the request context.
 */
const pgClientSources = new WeakMap<object, string>()

function getClientReplicationLagCacheKey(c: Context, pool: PluginPgClient) {
  return pgClientSources.get(pool) ?? getReplicationLagCacheKey(c)
}

const REPLICATION_LAG_THRESHOLD_SECONDS = 180
export interface ChannelLookupResult { id: number, name: string, allow_device_self_set: boolean, public: boolean, owner_org: string }
// Bandwidth is unlimited on every plan: it is never a plan action.
export { buildPlanValidationExpression, type PlanAction } from './plan_sql.ts'
type ReadReplicaHyperdriveBinding = 'HYPERDRIVE_CAPGO_READ_EU'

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
const READ_REPLICA_ROUTES: { region: ServingRegion, binding: ReadReplicaHyperdriveBinding }[] = [
  { region: 'EU', binding: 'HYPERDRIVE_CAPGO_READ_EU' },
]

export function selectOne(pgClient: PluginPgClient) {
  // which doesn't work with Supabase pooler in transaction mode
  return pgClient.query('SELECT 1')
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

/**
 * Query replication lag from the REPLICA database (see REPLICA_LAG_QUERY).
 * Uses the existing pool - no new connections.
 */
async function queryReplicaLag(c: Context, pool: PluginPgClient): Promise<ReplicationLagStatus> {
  try {
    const result = await pool.query(REPLICA_LAG_QUERY)
    const lagSeconds = replicationLagSecondsFromQueryRow(result.rows[0])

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
    if (error instanceof Error && error.name === 'AbortError')
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error querying replica lag', error })
    return {
      status: 'unknown',
      max_lag_seconds: null,
    }
  }
}

async function getCachedReplicaLag(c: Context, pool: PluginPgClient): Promise<ReplicationLagStatus> {
  const cacheKey = getClientReplicationLagCacheKey(c, pool)
  const replicationLagInflight = getReplicationLagInflight(c)
  const memoryEntry = getFreshReplicationLagMemoryEntry(cacheKey)
  if (memoryEntry)
    return memoryEntry

  const existingQuery = replicationLagInflight.get(cacheKey)
  if (existingQuery)
    return existingQuery

  const cacheHelper = new CacheHelper(c)
  const cacheRequest = replicationLagCacheRequest(cacheHelper, cacheKey)
  const cachedEntry = await cacheHelper.matchJson<ReplicationLagStatus & { expiresAt: number }>(cacheRequest)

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
      const expiresAt = Date.now() + REPLICATION_LAG_CACHE_TTL_SECONDS * 1000
      setReplicationLagMemoryEntry(cacheKey, status, expiresAt)
      await cacheHelper.putJson(cacheRequest, { ...status, expiresAt }, REPLICATION_LAG_CACHE_TTL_SECONDS)
      return status
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') {
        const mem = getFreshReplicationLagMemoryEntry(cacheKey)
        if (mem)
          return mem
        if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
          const fromDisk: ReplicationLagStatus = {
            status: cachedEntry.status,
            max_lag_seconds: cachedEntry.max_lag_seconds,
          }
          setReplicationLagMemoryEntry(cacheKey, fromDisk, cachedEntry.expiresAt)
          return fromDisk
        }
      }
      return {
        status: 'unknown' as ReplicationStatus,
        max_lag_seconds: null,
      }
    })
    .finally(() => {
      replicationLagInflight.delete(cacheKey)
    })

  replicationLagInflight.set(cacheKey, query)
  return query
}

/** For tests: wrapped read clients skip `.end()` only when the underlying Hyperdrive handle does. */
export function pluginReadClientSkipsEnd(db: PluginPgClient): boolean {
  return skipEndClients.has(db)
}

/** Refresh the cached replica lag status (memory + Cache API) with one probe at most. */
export function refreshReplicationLag(c: Context, pool: PluginPgClient) {
  return getCachedReplicaLag(c, pool)
}

/**
 * Set replication lag headers on hot plugin responses using a 60-second cache.
 */
export async function setReplicationLagHeader(c: Context, pool: PluginPgClient, options: { probeOnMiss?: boolean } = {}): Promise<void> {
  // Hot path: only use in-memory lag. Cold Cache API / DB probe runs in background
  // so a miss cannot add another Hyperdrive RTT to /updates P999.
  const cacheKey = getClientReplicationLagCacheKey(c, pool)
  const memoryEntry = getFreshReplicationLagMemoryEntry(cacheKey)
  if (memoryEntry) {
    safeSetResponseHeader(c, 'X-Replication-Lag', memoryEntry.status)
    if (memoryEntry.max_lag_seconds !== null) {
      safeSetResponseHeader(c, 'X-Replication-Lag-Seconds', String(Math.round(memoryEntry.max_lag_seconds)))
    }
    return
  }

  safeSetResponseHeader(c, 'X-Replication-Lag', 'unknown')
  if (options.probeOnMiss !== false)
    backgroundTask(c, getCachedReplicaLag(c, pool))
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

const EU_READ_REPLICA_ROUTE = READ_REPLICA_ROUTES.find(route => route.region === 'EU')!

function findRegionalReadReplicaRoute(c: Context, dbRegion: string | undefined) {
  return READ_REPLICA_ROUTES.find(route => route.region === dbRegion && c.env[route.binding])
}

/** False for every region but EU: their replicas are retired and they read through the EU one. */
function hasOwnReplica(region: string | undefined) {
  return READ_REPLICA_ROUTES.some(route => route.region === region)
}

/**
 * A replica a restricted policy may read: an allowed region's own, or the
 * EU one as the replica of an allowed region without one of its own. Never
 * the replica of an excluded region that has its own, nor the primary.
 */
function isPolicyReplicaRoute(regions: readonly string[], route: typeof READ_REPLICA_ROUTES[number]) {
  return regions.includes(route.region)
    || (route === EU_READ_REPLICA_ROUTE && regions.some(region => !hasOwnReplica(region)))
}

/**
 * Replica a request reads when it is not behind: the EU replica for requests
 * on the KV plugin state path (readsUseEUReplica), so their misses and
 * fallbacks leave the regional replica alone; otherwise the region's own.
 * A region without a replica of its own (every region but EU) reads the
 * EU one, never the primary.
 */
function findHomeReadReplicaRoute(c: Context, dbRegion: string | undefined) {
  // Before the regional lookup: a region at `on` keeps working once its own binding is removed.
  if (c.env[EU_READ_REPLICA_ROUTE.binding] && readsUseEUReplica(c))
    return EU_READ_REPLICA_ROUTE
  const regional = findRegionalReadReplicaRoute(c, dbRegion)
  if (regional || !dbRegion || !c.env[EU_READ_REPLICA_ROUTE.binding])
    return regional
  return EU_READ_REPLICA_ROUTE
}

/**
 * Home replica of this request (findHomeReadReplicaRoute), or the EU replica
 * while the regional one is measured more than READ_REPLICA_FALLBACK_LAG_SECONDS
 * behind it.
 */
function findReadReplicaRoute(c: Context, dbRegion: string | undefined) {
  const policy = requestServingPolicy(c)
  if (policy && isRestrictedServingPolicy(policy)) {
    const candidates = READ_REPLICA_ROUTES.filter(route => isPolicyReplicaRoute(policy.regions, route) && c.env[route.binding])
    // The request region's replica: its own, or EU for an allowed region without one.
    const homeRegion = policy.regions.some(region => region === dbRegion) ? (hasOwnReplica(dbRegion) ? dbRegion : EU_READ_REPLICA_ROUTE.region) : undefined
    const regional = candidates.find(route => route.region === homeRegion)
    const selected = regional && !isReplicaTooFarBehind(regional.binding)
      ? regional
      : candidates.find(route => !isReplicaTooFarBehind(route.binding))
    if (!selected)
      throw quickError(503, 'serving_region_unavailable', 'No allowed regional backend is available')
    return selected
  }
  const route = findHomeReadReplicaRoute(c, dbRegion)
  if (!route || route === EU_READ_REPLICA_ROUTE || !c.env[EU_READ_REPLICA_ROUTE.binding] || !isReplicaTooFarBehind(route.binding))
    return route
  return EU_READ_REPLICA_ROUTE
}

/**
 * This request's home read replica (findHomeReadReplicaRoute), without
 * selecting or connecting it. Labels answers filled from it (read cache
 * entries): it ignores the lag fallback to EU, so their edge cache TTL keeps
 * the home replica's lag cap.
 */
export function getReadReplicaBinding(c: Context): string | null {
  const policy = requestServingPolicy(c)
  if (policy && isRestrictedServingPolicy(policy)) {
    const source = c.get('databaseSource')
    return READ_REPLICA_ROUTES.find(route => route.binding === source && isPolicyReplicaRoute(policy.regions, route))?.binding ?? null
  }
  const route = findHomeReadReplicaRoute(c, getClientDbRegionSB(c))
  if (route)
    return route.binding
  return isLocalWorkerEnv(c) && existInEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL')
    ? 'local_read_replica'
    : null
}

function getReadOnlyDatabaseURL(c: Context, dbRegion: string | undefined): string | null {
  const selectedRoute = findReadReplicaRoute(c, dbRegion)
  if (!selectedRoute)
    return null

  // KV plugin state requests and regions without a replica read EU by design
  // (findHomeReadReplicaRoute): not worth a log line each.
  if (selectedRoute.region !== dbRegion && READ_REPLICA_ROUTES.some(route => route.region === dbRegion) && !(selectedRoute === EU_READ_REPLICA_ROUTE && readsUseEUReplica(c)))
    cloudlog({ requestId: c.get('requestId'), message: 'Reading from an alternate regional replica', dbRegion, selectedRegion: selectedRoute.region })
  setDatabaseSource(c, selectedRoute.binding)
  return c.env[selectedRoute.binding].connectionString
}

function isLocalWorkerEnv(c: Context): boolean {
  return existInEnv(c, 'ENV_NAME') && getEnv(c, 'ENV_NAME').endsWith('-local')
}

function getLocalReadOnlyDatabaseURL(c: Context): string | null {
  if (!isLocalWorkerEnv(c) || !existInEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL'))
    return null

  setDatabaseSource(c, 'local_read_replica')
  return fixSupabaseHost(getEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL'))
}

export function getDatabaseURL(c: Context, readOnly = false, preferredReadRegion?: ServingRegion): string {
  const policy = requestServingPolicy(c)
  if (!readOnly && policy && isRestrictedServingPolicy(policy))
    throw quickError(503, 'serving_region_unavailable', 'Legacy server storage is unavailable with regional serving restrictions')
  const dbRegion = readOnly ? preferredReadRegion ?? getClientDbRegionSB(c) : getClientDbRegionSB(c)

  // For read-only queries, use region to avoid Network latency
  if (readOnly) {
    const readOnlyDatabaseURL = getReadOnlyDatabaseURL(c, dbRegion)
    if (readOnlyDatabaseURL)
      return readOnlyDatabaseURL

    const localReadOnlyDatabaseURL = getLocalReadOnlyDatabaseURL(c)
    if (localReadOnlyDatabaseURL)
      return localReadOnlyDatabaseURL
  }

  // Read routing fails closed in every runtime, including direct/Deno entrypoints.
  if (readOnly) {
    throw new Error('Read replica is required for this endpoint')
  }

  if (c.env.HYPERDRIVE_CAPGO_DIRECT_EU && !shouldSkipDirectHyperdriveFallback(c)) {
    setDatabaseSource(c, 'HYPERDRIVE_CAPGO_DIRECT_EU')
    return c.env.HYPERDRIVE_CAPGO_DIRECT_EU.connectionString
  }

  if (c.env.HYPERDRIVE_CAPGO_DIRECT_EU) {
  }

  // Main DB write poller EU region in supabase
  if (existInEnv(c, 'MAIN_SUPABASE_DB_URL')) {
    setDatabaseSource(c, 'sb_pooler_main')
    return getEnv(c, 'MAIN_SUPABASE_DB_URL')
  }

  // Default Supabase direct connection used for testing or if no other option is available
  setDatabaseSource(c, 'direct')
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

/**
 * Create a DB client for this request.
 *
 * Hyperdrive connection lifecycle (explicit Cloudflare contract):
 * @see https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/
 * - New `pg.Client` inside each request. Never create/cache Client/Pool in global scope.
 * - `await client.connect()`, then query.
 * - Do **not** call `client.end()` / `pool.end()`: "Workers-to-Hyperdrive connections
 *   are automatically cleaned up when the request ends"; origin pool stays open.
 *
 * Non-Hyperdrive (local/direct/pooler): `Pool` + explicit `closeClient`/`end()`.
 */
export async function getPgClient(c: Context, readOnly = false, preferredReadRegion?: ServingRegion): Promise<PluginPgClient> {
  if (isPluginStateServed(c)) {
    // A request answered from the KV plugin state reached Postgres: a query
    // the state does not cover. Strict mode (tests) fails it.
    if (isPluginStateStrict(c))
      throw new PluginStateMiss('strict mode: database connection requested by a request served from KV')
    cloudlog({ requestId: c.get('requestId'), message: 'plugin state request opened a database connection', path: c.req.path })
  }
  const dbUrl = getDatabaseURL(c, readOnly, preferredReadRegion)
  const requestId = c.get('requestId')
  const appName = c.res.headers.get('X-Worker-Source') ?? 'unknown source'
  const dbName = String(c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? 'unknown source')
  const readOnlyOptions = readOnlyStartupOptions(dbName, readOnly)
  const readAbortSignal = readOnly ? c.get('pluginReadAbortSignal') : undefined
  const isWorkerd = getRuntimeKey() === 'workerd'
  // Match on the actual connection string (not just databaseSource metadata) so the
  // Hyperdrive Client contract cannot silently become Pool+end() if c.set is missed.
  const useHyperdriveClient = isWorkerd && isHyperdriveConnectionString(c, dbUrl)

  if (useHyperdriveClient) {
    const client = new Client({
      connectionString: dbUrl,
      application_name: `${appName}-${dbName}`,
      connectionTimeoutMillis: 10000,
      // PgBouncer/Supabase pooler doesn't support the 'options' startup parameter
      options: readOnlyOptions,
    })
    client.on('error', (err: Error) => {
      cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
    })
    await client.connect()
    skipEndClients.add(client)
    pgClientSources.set(client, dbName)
    const withMode = setPgAccessMode(client, readOnly)
    if (readAbortSignal && readOnly) {
      const wrapped = wrapPluginReadOnlyClientForRequestSignal(withMode, readAbortSignal, skipEndClients.has(withMode))
      inheritPgAccessMode(withMode, wrapped)
      return wrapped
    }
    return withMode
  }

  const pool = new Pool({
    connectionString: dbUrl,
    max: isWorkerd ? 1 : 4,
    application_name: `${appName}-${dbName}`,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 10000,
    maxLifetimeSeconds: 30 * 60,
    // PgBouncer/Supabase pooler doesn't support the 'options' startup parameter
    options: readOnlyOptions,
  })

  pool.on('error', (err: Error) => {
    cloudlogErr({ requestId, message: 'PG Pool Error', databaseSource: dbName, error: serializePostgresError(err) })
  })

  // pg-pool drops its idle error listener while a client is checked out. Keep a
  // permanent one so a server-side kill (e.g. idle_in_transaction_session_timeout)
  // during a transaction rejects the next query instead of crashing the worker.
  // Idle-client errors are already logged as 'PG Pool Error', so only log here
  // while the client is checked out.
  const checkedOut = new WeakSet<object>()
  pool.on('acquire', client => checkedOut.add(client))
  pool.on('release', (_err, client) => checkedOut.delete(client))
  pool.on('connect', (client) => {
    client.on('error', (err: Error) => {
      if (checkedOut.has(client))
        cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
    })
  })

  pgClientSources.set(pool, dbName)
  const withMode = setPgAccessMode(pool, readOnly)
  if (readAbortSignal && readOnly) {
    const wrapped = wrapPluginReadOnlyClientForRequestSignal(withMode, readAbortSignal, skipEndClients.has(withMode))
    inheritPgAccessMode(withMode, wrapped)
    return wrapped
  }
  return withMode
}

/**
 * Request-scoped client that opens the database connection on the first
 * query. /updates answers served from the edge cache never touch Postgres, so
 * they must not pay a Hyperdrive connect either.
 */
export interface LazyPgClient {
  client: PluginPgClient
  isConnected: () => boolean
  close: () => unknown
}

const lazyPgQueryCounts = new WeakMap<object, number>()
const lazyPgClients = new WeakMap<object, () => Promise<PluginPgClient>>()
const LAZY_PG_CONNECT_ERROR = Symbol('lazy-pg-connect-error')

function markLazyPgConnectError(error: unknown) {
  const marked = error instanceof Error ? error : new Error(String(error))
  ;(marked as Error & { [LAZY_PG_CONNECT_ERROR]?: true })[LAZY_PG_CONNECT_ERROR] = true
  return marked
}

/**
 * True when a lazy client failed to open its connection (not a query error).
 * Drizzle wraps client rejections (DrizzleQueryError), so follow the cause chain.
 */
export function isLazyPgConnectError(error: unknown) {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if ((current as Error & { [LAZY_PG_CONNECT_ERROR]?: true })[LAZY_PG_CONNECT_ERROR] === true)
      return true
    current = current.cause
  }
  return false
}

/** Queries sent through lazy clients during this request (all lazy clients combined). */
export function getLazyPgQueryCount(c: Context) {
  return lazyPgQueryCounts.get(c.req.raw) ?? 0
}

export interface LazyPgClientOptions {
  /** Refuse to connect with this message (plugin state strict mode). */
  forbidConnect?: string
  /** Called once when the connection is first requested. */
  onConnect?: () => void
}

export function createLazyPgClient(c: Context, readOnly = false, options: LazyPgClientOptions = {}): LazyPgClient {
  let inner: Promise<PluginPgClient> | null = null
  const ensure = () => {
    if (!inner) {
      if (options.forbidConnect)
        return Promise.reject(new PluginStateMiss(options.forbidConnect))
      options.onConnect?.()
    }
    inner ??= getPgClient(c, readOnly).then((db) => {
      const source = pgClientSources.get(db)
      if (source !== undefined)
        pgClientSources.set(client, source)
      return db
    }, (error: unknown) => {
      throw markLazyPgConnectError(error)
    })
    return inner
  }
  const client = {
    query: (...args: unknown[]) => {
      lazyPgQueryCounts.set(c.req.raw, getLazyPgQueryCount(c) + 1)
      // Edge cache refills skip Hyperdrive's query cache (read synchronously,
      // while the caller's async context is still current).
      const queryArgs = freshQueryArgs(args)
      return ensure().then(db => (db.query as (...queryArgs: unknown[]) => unknown)(...queryArgs))
    },
  } as unknown as PluginPgClient
  lazyPgClients.set(client, ensure)
  return {
    client,
    isConnected: () => inner !== null,
    close: async () => {
      if (!inner)
        return
      const db = await inner.catch(() => null)
      if (db)
        return closeClient(c, db)
    },
  }
}

export function getPgExecutor(db: PluginPgClient, options?: { logger?: boolean }) {
  // Keep SQL logging on by default for API/trigger diagnostics.
  // Plugin hot paths pass `{ logger: false }` to avoid per-request log CPU/volume.
  const database = pgExecutor(db, options?.logger === false ? undefined : { logQuery: text => cloudlog({ message: text }) })
  const resolve = lazyPgClients.get(db)
  if (resolve) {
    // Resolve only when a transaction is requested, then use the real handle's
    // access mode and Pool checkout. A lazy proxy has neither of those itself.
    database.transaction = async (run, config) => getPgExecutor(await resolve(), options).transaction(run, config)
  }
  return database
}

export interface ReadOnlyPgSession {
  pgSession: ReturnType<typeof getPgExecutor>
  pgClient: PluginPgClient
  cleanup: () => Promise<void>
  /** When true, the caller owns closing the client after a successful run (lazy /updates edge cache). */
  keepOpenAfterSuccess?: boolean
}

/**
 * Run read-only plugin work once, retrying on a fresh Hyperdrive client when the
 * first attempt hits a connection-class error matched by isReadOnlyPgConnectionRetryError.
 * Shared isTransientDatabaseError is unchanged (not-queryable still maps to 500 after
 * retry exhaustion). A dead pg.Client poisons every later query in the same request
 * unless we reconnect.
 */
function readOnlyPgRetryBackoffMs(): number {
  const jitter = new Uint8Array(1)
  crypto.getRandomValues(jitter)
  return 25 + (jitter[0] % 26)
}

async function closeReadOnlyPgSession(
  c: Context,
  context: string,
  session: ReadOnlyPgSession,
  succeeded: boolean,
  preserveError?: unknown,
): Promise<void> {
  if (succeeded && session.keepOpenAfterSuccess)
    return
  try {
    await session.cleanup()
  }
  catch (cleanupError) {
    if (preserveError !== undefined) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'read_only_pg_cleanup_failed',
        context,
        error: serializePostgresError(cleanupError),
        databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? null,
      })
      return
    }
    throw cleanupError
  }
}

export async function withReadOnlyPgTransientRetry<T>(
  c: Context,
  context: string,
  createSession: () => Promise<ReadOnlyPgSession>,
  run: (session: ReadOnlyPgSession) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let session: ReadOnlyPgSession | undefined
    try {
      session = await createSession()
      const result = await run(session)
      await closeReadOnlyPgSession(c, context, session, true)
      return result
    }
    catch (error) {
      const willRetry = attempt === 0 && isReadOnlyPgConnectionRetryError(error)
      if (session)
        await closeReadOnlyPgSession(c, context, session, false, error)
      if (willRetry) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'read_only_pg_transient_retry',
          context,
          databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? null,
        })
        await new Promise(resolve => setTimeout(resolve, readOnlyPgRetryBackoffMs()))
        continue
      }
      throw error
    }
  }

  throw new Error('unreachable read_only_pg_transient_retry')
}

export function logPgError(
  c: Context,
  functionName: string,
  error: unknown,
  diagnostics: Record<string, unknown> = {},
) {
  const cf = c.req.raw.cf
  const serializedDiagnostics = serializePostgresLogValue(diagnostics)
  const callerDiagnostics = serializedDiagnostics !== null
    && typeof serializedDiagnostics === 'object'
    && !Array.isArray(serializedDiagnostics)
    ? serializedDiagnostics as Record<string, unknown>
    : { context: serializedDiagnostics }

  // This deliberately verbose payload is temporary while investigating the
  // intermittent getAppOwnerPostgres replica/Hyperdrive failure.
  cloudlogErr({
    requestId: c.get('requestId'),
    message: `${functionName} - PostgreSQL Error`,
    error: serializePostgresError(error),
    diagnostics: {
      ...callerDiagnostics,
      version: 1,
      functionName,
      databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? 'unknown',
      workerSource: c.res.headers.get('X-Worker-Source') ?? 'unknown',
      runtime: getRuntimeKey(),
      request: {
        method: c.req.method,
        path: c.req.path,
        rayId: c.req.header('cf-ray') ?? c.get('requestId'),
        userAgent: c.req.header('user-agent'),
        colo: cf?.colo,
        continent: cf?.continent,
        country: cf?.country,
      },
    },
  })
}

export function closeClient(c: Context, db: PluginPgClient) {
  // Hyperdrive: do not end() — connection-lifecycle docs say GC cleans the edge hop.
  // https://developers.cloudflare.com/hyperdrive/concepts/connection-lifecycle/
  if (skipEndClients.has(db))
    return

  // Non-Hyperdrive Pool: must end() or we leak sockets (the old workerd sawtooth).
  return backgroundTask(c, Promise.resolve(db.end()).catch((error: unknown) => {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'PG client end failed',
      error,
    })
  }))
}

export function requestInfosChannelDevicePostgres(
  c: Context,
  app_id: string,
  device_id: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.channelDevice(device_id, includeManifest, includeMetadata)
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
  options: { edgeCache?: boolean, pluginVersion?: string | null } = {},
) {
  const fallback = typeof fallbackChannelName === 'string' && fallbackChannelName.trim() !== ''
    ? fallbackChannelName.trim()
    : null
  const state = pluginStateQueriesFor(pgDb, app_id)

  // App-level lookups (channel by id / name, public default) can come from
  // the edge cache; per-device overrides below are always read live.
  const appLevel = <T>(lookup: string, params: Record<string, string>, load: () => Promise<T | null>) => options.edgeCache
    ? getCachedChannelLookup(c, app_id, lookup, { ...params, platform }, load).then(result => result.value)
    : load()

  const loadChannelById = async (channelId: number) => {
    if (state) {
      const channel = await state.effectiveChannelById(channelId, platform)
      return channel?.name ? channel : null
    }
    const { rows: [channel] } = await pgDb.execute<ReyloRows['plugin.channelOverride']>(sql`
      SELECT c.id::float8 AS id, c.name
      FROM public.channels c WHERE c.app_id = ${app_id} AND c.id = ${channelId} AND ${platformFilter(platform)} AND (c.public OR c.allow_device_self_set) LIMIT 1
    `)
    return channel?.name ? channel : null
  }
  const getChannelById = (channelId: number) => appLevel('effective_by_id', { id: String(channelId) }, () => loadChannelById(channelId))

  if (shouldReadChannelSelfOverrideForPluginVersion(options.pluginVersion) && isChannelSelfStoreEnabled(c as any)) {
    const storedOverride = await getChannelSelfOverride(c as any, app_id, device_id.toLowerCase())
    if (storedOverride?.channel_id.id) {
      const channel = await getChannelById(storedOverride.channel_id.id)
      if (channel?.name)
        return channel
    }
  }

  if (hasChannelDeviceOverrides) {
    const channel = state
      ? await state.effectiveOverrideChannel(device_id)
      : (await pgDb.execute<ReyloRows['plugin.channelDevice']>(sql`
        SELECT c.id::float8 AS id, c.name FROM public.channel_devices d
        JOIN public.channels c ON d.channel_id = c.id AND c.app_id = ${app_id}
        WHERE d.device_id = ${device_id} AND d.app_id = ${app_id} LIMIT 1
      `)).rows.at(0)
    if (channel?.name)
      return channel
  }
  const loadChannelByName = async (channelName: string | null) => {
    if (state) {
      const channel = await state.effectiveChannelByName(channelName, platform)
      return channel?.name ? channel : null
    }
    const { rows: [channel] } = await pgDb.execute<ReyloRows['plugin.channelDefault']>(sql`
      SELECT c.id::float8 AS id, c.name
      FROM public.channels c WHERE c.app_id = ${app_id} AND ${defaultFilter(platform, channelName)} ORDER BY c.name, c.id LIMIT 1
    `)
    return channel?.name ? channel : null
  }
  const getChannelByName = (channelName: string | null) => channelName
    ? appLevel('effective_by_name', { name: channelName }, () => loadChannelByName(channelName))
    : appLevel('effective_public', {}, () => loadChannelByName(null))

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
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.channelById(channelId, includeManifest, includeMetadata)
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
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.defaultChannel(platform, defaultChannel, includeManifest, includeMetadata)
  return readChannel(pgDb, app_id, { kind: 'default', platform, name: defaultChannel }, false, includeMetadata, includeManifest)
}

/**
 * Read replicas cancel queries that block WAL replay ("canceling statement due
 * to conflict with recovery", SQLSTATE 40001). The statement only lost a race
 * with replay, so running it again on the same connection normally succeeds.
 */
export function isRecoveryConflictError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; current && typeof current === 'object' && depth < 5; depth++) {
    const { message } = current as { message?: unknown }
    if (typeof message === 'string' && message.includes('canceling statement due to conflict with recovery'))
      return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

export async function retryOnRecoveryConflict<T>(c: Context, queryName: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (error) {
    if (!isRecoveryConflictError(error))
      throw error
    cloudlog({ requestId: c.get('requestId'), message: 'replica_recovery_conflict_retry', queryName })
    return await run()
  }
}

const MANIFEST_ROWS_CACHE_PATH = '/.manifest-rows-v1'
// manifest_persist inserts a version's rows once, in the same transaction that
// sets manifest_count, and never rewrites them. A non-empty row set is final and
// safe to keep a day; empty sets are not cached because the insert may land later.
const MANIFEST_ROWS_CACHE_TTL_SECONDS = 86400

interface ManifestRow { file_name: string, file_hash: string, s3_path: string }

export async function requestManifestEntriesPostgres(
  c: Context,
  versionId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
  appId?: string,
): Promise<ManifestRow[]> {
  const state = pluginStateQueriesFor(pgDb, appId)
  if (state)
    return state.manifestEntries(versionId)
  // Cache raw rows by version id (not final download URLs — those embed device_id).
  const helper = new CacheHelper(c)
  const cacheKey = helper.buildRequest(MANIFEST_ROWS_CACHE_PATH, { version_id: String(versionId) })
  const cached = await helper.matchJson<ManifestRow[]>(cacheKey)
  if (cached)
    return cached

  const rows = await retryOnRecoveryConflict(c, 'manifest_entries', async () => {
    const result = await pgDb.execute<VersionManifestRow>(versionManifestRowsSql(sql`${versionId}::bigint`))
    return completeVersionManifest(result.rows)
  })

  // Cache API size limits may reject huge manifests; the put fails open.
  // With the /updates edge cache on, the rows also carry the app's purge tag.
  if (rows.length > 0) {
    const tags = appId ? updatesCacheTags(c, appId) : undefined
    await backgroundTask(c, helper.putJson(cacheKey, rows, MANIFEST_ROWS_CACHE_TTL_SECONDS, { tags }))
  }
  return rows
}

export function requestInfosChannelByIdPostgresRollout(
  c: Context,
  app_id: string,
  channelId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.channelByIdRollout(channelId, includeMetadata)
  return readChannel(pgDb, app_id, { kind: 'id', channelId }, true, includeMetadata)
}

export function requestInfosChannelDevicePostgresRollout(
  c: Context,
  app_id: string,
  device_id: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.channelDeviceRollout(device_id, includeMetadata)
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
  const state = pluginStateQueriesFor(pgDb, app_id)
  if (state)
    return state.defaultChannelRollout(platform, defaultChannel, includeMetadata)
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
    ? await requestManifestEntriesPostgres(c, selectedVersion.id, pgDb, appId)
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
  /**
   * When false, skip manifest json_agg / follow-up fetch in channel queries.
   * Used by /updates to avoid loading thousands of files before the up-to-date short-circuit.
   */
  includeManifest?: boolean
  rolloutChannelCount?: number | null
  rolloutPausedVersionNames?: string[] | null
  currentVersionName: string
  includeMetadata?: boolean
  channelSelfOverrideChannelId?: number | null
  /**
   * Wraps the app-level default-channel read (e.g. with the /updates edge
   * cache). Per-device override reads always go to Postgres.
   */
  loadDefaultChannel?: DefaultChannelLoader
}

export type DefaultChannelLoader = <T>(mode: 'standard' | 'rollout', load: () => Promise<T>) => Promise<T | null | undefined>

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
    includeManifest,
    rolloutChannelCount,
    rolloutPausedVersionNames,
    currentVersionName,
    includeMetadata = false,
    channelSelfOverrideChannelId,
    loadDefaultChannel,
  } = options
  const shouldQueryChannelOverride = channelDeviceCount === undefined || channelDeviceCount === null ? true : channelDeviceCount > 0
  const shouldFetchManifest = includeManifest !== false
    && (manifestBundleCount == null || manifestBundleCount > 0)
  const isPausedRolloutVersion = Array.isArray(rolloutPausedVersionNames) && rolloutPausedVersionNames.includes(currentVersionName)
  const shouldUseRolloutPath = (rolloutChannelCount ?? 0) > 0 || isPausedRolloutVersion

  if (!shouldUseRolloutPath) {
    const runPair = async (
      deviceClient: typeof pgDb,
      channelClient: typeof pgDb,
    ) => {
      let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgres> | ReturnType<typeof requestInfosChannelDevicePostgres> | Promise<null>

      if (typeof channelSelfOverrideChannelId === 'number') {
        channelDevice = requestInfosChannelByIdPostgres(c, app_id, channelSelfOverrideChannelId, deviceClient, shouldFetchManifest, includeMetadata)
      }
      else if (shouldQueryChannelOverride) {
        channelDevice = requestInfosChannelDevicePostgres(c, app_id, device_id, deviceClient, shouldFetchManifest, includeMetadata)
      }
      else {
        channelDevice = Promise.resolve(null)
      }
      const loadChannel = () => requestInfosChannelPostgres(c, platform, app_id, defaultChannel, channelClient, shouldFetchManifest, includeMetadata)
      const channel = loadDefaultChannel ? loadDefaultChannel('standard', loadChannel) : loadChannel()
      const [channelOverride, channelData] = await Promise.all([channelDevice, channel])
      return { channelData, channelOverride }
    }

    return (async () => {
      try {
        // Single pg.Client serializes queries; use a second Hyperdrive client when
        // both override + default channel are needed so the two RTTs overlap.
        const needsParallelClients = shouldQueryChannelOverride || typeof channelSelfOverrideChannelId === 'number'
        // Answered by the KV plugin state: no second connection to open.
        if (needsParallelClients && getRuntimeKey() === 'workerd' && !pluginStateQueriesFor(pgDb, app_id)) {
          try {
            if (loadDefaultChannel) {
              // Lazy: a default channel served from the edge cache never connects.
              const lazyParallelClient = createLazyPgClient(c, true)
              try {
                return await runPair(pgDb, getPgExecutor(lazyParallelClient.client, { logger: false }))
              }
              finally {
                await lazyParallelClient.close()
              }
            }
            const parallelClient = await getPgClient(c, true)
            try {
              const parallelDb = getPgExecutor(parallelClient, { logger: false })
              return await runPair(pgDb, parallelDb)
            }
            finally {
              await closeClient(c, parallelClient)
            }
          }
          catch {
            // Latency opt only — fall back to serial queries on the primary client.
          }
        }
        return await runPair(pgDb, pgDb)
      }
      catch (e) {
        logPgError(c, 'requestInfosPostgres', e)
        throw e
      }
    })()
  }

  let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgresRollout> | ReturnType<typeof requestInfosChannelDevicePostgresRollout> | Promise<null>
  if (typeof channelSelfOverrideChannelId === 'number') {
    channelDevice = requestInfosChannelByIdPostgresRollout(c, app_id, channelSelfOverrideChannelId, pgDb, includeMetadata)
  }
  else if (shouldQueryChannelOverride) {
    channelDevice = requestInfosChannelDevicePostgresRollout(c, app_id, device_id, pgDb, includeMetadata)
  }
  else {
    channelDevice = Promise.resolve(null)
  }
  const loadRolloutChannel = () => requestInfosChannelPostgresRollout(c, platform, app_id, defaultChannel, pgDb, includeMetadata)
  const channel = loadDefaultChannel ? loadDefaultChannel('rollout', loadRolloutChannel) : loadRolloutChannel()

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
  /** stripe_info.trial_at, only selected for the edge cache (bounds how long plan_valid holds). */
  plan_trial_at?: string | null
}

/**
 * App owner + plan lookup. Throws on database errors so callers can tell a
 * missing app (null) from a failed read; caches must only store the former.
 */
export async function queryAppOwnerPostgres(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  actions: PlanAction[] = [],
  options: { includeTrialAt?: boolean } = {},
): Promise<AppOwnerPostgresResult | null> {
  if (actions.length === 0)
    return null
  const state = pluginStateQueriesFor(pgDb, appId)
  if (state)
    return finishAppOwnerRow(c, appId, await state.appOwner(actions, options.includeTrialAt === true))
  const planExpression = buildPlanValidationExpression(actions, sql`apps.owner_org`)
  // Only the edge cache needs it (a constant NULL keeps the plain query shape).
  const planTrialAt = options.includeTrialAt
    ? sql<string | null>`(
        SELECT stripe_info.trial_at
        FROM public.stripe_info
        WHERE stripe_info.customer_id = (
          SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org
        )
      )`
    : sql<string | null>`NULL`

  const { rows: [appOwner] } = await pgDb.execute<AppOwnerPostgresResult>(ownerSql(appId, planExpression, planTrialAt))

  if (!appOwner)
    recordMissingAppRead(c, appId, (pgDb as { $client?: object }).$client)
  return finishAppOwnerRow(c, appId, appOwner)
}

interface MissingAppRead {
  source: string
  /** That replica was measured current when the answer was read (isReplicaMeasuredCurrent). */
  fresh: boolean
}

const missingAppReads = new WeakMap<object, Map<string, MissingAppRead>>()

/**
 * This request read "no such app" from the database itself (the plan
 * expression uses CURRENT_DATE, so Hyperdrive never answers it from its
 * query cache). Remembers the replica of the client that ran the query (a
 * request can open clients on different replicas) and whether this isolate
 * measured it current at that moment, synchronously and fail-closed; both
 * decide how long that answer may be kept (appStatus.ts). An answer from a
 * read cache records nothing.
 */
export function recordMissingAppRead(c: Context, appId: string, client?: object) {
  const source = client ? getClientReplicationLagCacheKey(c, client as PluginPgClient) : getReplicationLagCacheKey(c)
  let reads = missingAppReads.get(c.req.raw)
  if (!reads) {
    reads = new Map()
    missingAppReads.set(c.req.raw, reads)
  }
  reads.set(appId, { source, fresh: isReplicaMeasuredCurrent(source) })
}

/** Source this request read "no such app" from (recordMissingAppRead), or null. */
export function missingAppReadSource(c: Context, appId: string) {
  return missingAppReads.get(c.req.raw)?.get(appId)?.source ?? null
}

/** True when this request read "no such app" from a read replica measured current at that moment. */
export function missingAppReadFromFreshReplica(c: Context, appId: string) {
  return missingAppReads.get(c.req.raw)?.get(appId)?.fresh === true
}

/** A missing owner org keeps the cloud classification from the apps row. */
function finishAppOwnerRow(c: Context, appId: string, appOwner: any): AppOwnerPostgresResult | null {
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

export async function getAppOwnerPostgres(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  actions: PlanAction[] = [],
  options: { includeTrialAt?: boolean, rethrowReadOnlyConnectionErrors?: boolean } = {},
): Promise<AppOwnerPostgresResult | null> {
  try {
    return await queryAppOwnerPostgres(c, appId, pgDb, actions, options)
  }
  catch (e: unknown) {
    logPgError(c, 'getAppOwnerPostgres', e, {
      appId,
      planActions: actions,
    })
    if (isPluginStateMiss(e))
      throw e
    // A failed lookup is never "app missing": null makes callers answer a
    // publicly cached on_premise_app 429 for an hour. Any database error
    // (lost connection, no free connection slot, recovery conflict on a
    // replica) is rethrown so the request fails as a retryable 503 instead.
    if (isDatabaseOriginError(e) || (options?.rethrowReadOnlyConnectionErrors && isReadOnlyPgConnectionRetryError(e)))
      throw e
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
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return await state.blockProviderInfraRequests()
    const { rows: [app] } = await pgDb.execute<ReyloRows['plugin.providerBlock']>(sql`
      SELECT block_provider_infra_requests FROM public.apps WHERE app_id = ${appId} LIMIT 1
    `)

    if (!app)
      return { status: 'missing' }

    return { status: 'found', blockProviderInfraRequests: app.block_provider_infra_requests }
  }
  catch (e: unknown) {
    logPgError(c, 'getAppBlockProviderInfraRequestsPostgres', e)
    if (isPluginStateMiss(e))
      throw e
    return { status: 'error' }
  }
}

/** Bundle by name. Throws on database errors (caches must not store a failed read as missing). */
export async function queryAppVersionPostgres(
  appId: string,
  versionName: string,
  allowedDeleted: boolean | undefined,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ id: number, owner_org: string } | null> {
  const state = pluginStateQueriesFor(pgDb, appId)
  if (state)
    return state.appVersion(versionName, allowedDeleted)
  const { rows: [appVersion] } = await pgDb.execute<ReyloRows['plugin.appVersion']>(sql`
    SELECT id::float8 AS id, owner_org FROM public.app_versions
    WHERE app_id = ${appId} AND name = ${versionName}
      ${allowedDeleted === undefined ? sql`` : sql`AND deleted = ${allowedDeleted}`} LIMIT 1
  `)
  return appVersion ?? null
}

export interface AppVersionLookup {
  value: { id: number, owner_org: string } | null
  /** The read failed: `value` is null without the bundle being known missing. */
  failed: boolean
}

/** getAppVersionPostgres that tells a failed read from a missing bundle (callers that memoize must not keep a failure). */
export async function lookupAppVersionPostgres(
  c: Context,
  appId: string,
  versionName: string,
  allowedDeleted: boolean | undefined,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<AppVersionLookup> {
  try {
    return { value: await queryAppVersionPostgres(appId, versionName, allowedDeleted, pgDb), failed: false }
  }
  catch (e: unknown) {
    logPgError(c, 'getAppVersionPostgres', e)
    if (isPluginStateMiss(e))
      throw e
    return { value: null, failed: true }
  }
}

export async function getAppVersionPostgres(
  c: Context,
  appId: string,
  versionName: string,
  allowedDeleted: boolean | undefined,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ id: number, owner_org: string } | null> {
  return (await lookupAppVersionPostgres(c, appId, versionName, allowedDeleted, pgDb)).value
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
    const planExpression = buildPlanValidationExpression(actions, sql`app_versions.owner_org`)
    const { rows: versions } = await pgDb.execute<ReyloRows['plugin.versionPlan']>(sql`
      SELECT id::float8 AS id, owner_org, name, (${planExpression}) AS plan_valid
      FROM public.app_versions WHERE app_id = ${appId} AND name IN (${versionName}, 'builtin') LIMIT 2
    `)
    return versions
  }
  catch (e: unknown) {
    logPgError(c, 'getAppVersionsByAppIdPg', e)
    if (isPluginStateMiss(e))
      throw e
    return []
  }
}

/**
 * Devices of the app with a forced override, when there are at most `limit`
 * (snippet edge answers send them to the worker). null when there are more,
 * when the KV document cannot list them, or on a read error: the caller then
 * teaches the snippet nothing.
 */
export async function getOverriddenDeviceIdsPg(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  limit: number,
): Promise<string[] | null> {
  try {
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return await state.overriddenDeviceIds(limit)
    const { rows } = await pgDb.execute<ReyloRows['plugin.device']>(sql`
      SELECT device_id FROM public.channel_devices WHERE app_id = ${appId} LIMIT ${limit + 1}
    `)
    return rows.length > limit ? null : rows.map(row => row.device_id)
  }
  catch (e: unknown) {
    logPgError(c, 'getOverriddenDeviceIdsPg', e)
    return null
  }
}

export async function getChannelDeviceOverridePg(
  c: Context,
  appId: string,
  deviceId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ app_id: string, device_id: string, channel_id: { id: number, allow_device_self_set: boolean, name: string } } | null> {
  try {
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return await state.channelDeviceOverride(deviceId)
    const { rows: [result] } = await pgDb.execute<ReyloRows['plugin.channelInfo']>(sql`
      SELECT d.app_id, d.device_id, c.id::float8 AS channel_id, c.allow_device_self_set, c.name
      FROM public.channel_devices d LEFT JOIN public.channels c ON d.channel_id = c.id
      WHERE d.app_id = ${appId} AND d.device_id = ${deviceId} LIMIT 1
    `)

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
    if (isPluginStateMiss(e))
      throw e
    return null
  }
}

async function queryChannelByPg(
  appId: string,
  channelFilter: SQL,
  pgDb: ReturnType<typeof getPgExecutor>,
  stateFilter: { name: string } | { id: number },
): Promise<ChannelLookupResult | null> {
  const state = pluginStateQueriesFor(pgDb, appId)
  if (state)
    return state.channelLookup(stateFilter)
  const { rows: [channel] } = await pgDb.execute<ReyloRows['plugin.channelLookup']>(sql`
      SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org
      FROM public.channels WHERE app_id = ${appId} AND ${channelFilter} LIMIT 1
    `)
  return channel ?? null
}

/** Channel by name. Throws on database errors (caches must not store a failed read as missing). */
export function queryChannelByNamePg(
  appId: string,
  channelName: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<ChannelLookupResult | null> {
  return queryChannelByPg(appId, sql`name = ${channelName}`, pgDb, { name: channelName })
}

async function getChannelByPg(
  c: Context,
  appId: string,
  channelFilter: SQL,
  pgDb: ReturnType<typeof getPgExecutor>,
  logName: string,
  stateFilter: { name: string } | { id: number },
): Promise<ChannelLookupResult | null> {
  try {
    return await queryChannelByPg(appId, channelFilter, pgDb, stateFilter)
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
  return getChannelByPg(c, appId, sql`name = ${channelName}`, pgDb, 'getChannelByNamePg', { name: channelName })
}

export async function getChannelByIdPg(
  c: Context,
  appId: string,
  channelId: number,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, sql`id = ${channelId}`, pgDb, 'getChannelByIdPg', { id: channelId })
}

export async function getMainChannelsPg(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<{ name: string, ios: boolean, android: boolean, electron: boolean }[]> {
  try {
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return await state.mainChannels()
    const { rows: channels } = await pgDb.execute<ReyloRows['plugin.platforms']>(sql`
      SELECT name, ios, android, electron FROM public.channels WHERE app_id = ${appId} AND public
    `)
    return channels
  }
  catch (e: unknown) {
    logPgError(c, 'getMainChannelsPg', e)
    if (isPluginStateMiss(e))
      throw e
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
    await pgDb.execute(sql`DELETE FROM public.channel_devices WHERE app_id = ${appId} AND device_id = ${deviceId}`)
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
    await pgDb.execute(sql`
      INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)
      VALUES (${data.device_id}, ${data.channel_id}, ${data.app_id}, ${data.owner_org}, true)
      ON CONFLICT (device_id, app_id) DO UPDATE
      SET channel_id = excluded.channel_id, is_self_set = true, updated_at = ${new Date()}
    `)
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
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return await state.channels(condition)
    const publicFilter = 'public' in condition ? sql`AND public = ${condition.public}` : sql``
    const filter = 'defaultChannel' in condition && condition.defaultChannel
      ? sql`AND name = ${condition.defaultChannel}`
      : publicFilter
    const { rows: channels } = await pgDb.execute<ReyloRows['plugin.channels']>(sql`
      SELECT id::float8 AS id, name, ios, android, electron, public FROM public.channels WHERE app_id = ${appId} ${filter}
    `)
    return channels
  }
  catch (e: unknown) {
    logPgError(c, 'getChannelsPg', e)
    if (isPluginStateMiss(e))
      throw e
    return []
  }
}

export async function getAppByIdPg(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  actions: PlanAction[] = [],
): Promise<{ owner_org: string, plan_valid: boolean } | null> {
  try {
    if (actions.length === 0)
      return null
    const state = pluginStateQueriesFor(pgDb, appId)
    if (state)
      return (await state.appById(actions)) as { owner_org: string, plan_valid: boolean } | null
    const planExpression = buildPlanValidationExpression(actions, sql`apps.owner_org`)
    const { rows: [app] } = await pgDb.execute<ReyloRows['plugin.appPlan']>(sql`
      SELECT owner_org, (${planExpression}) AS plan_valid FROM public.apps WHERE app_id = ${appId} LIMIT 1
    `)
    return app
  }
  catch (e: unknown) {
    // Rethrow: a null here means "app missing" and returns a publicly cached
    // on_premise_app 429. Database failures must surface as 503 via onError.
    logPgError(c, 'getAppByIdPg', e)
    throw e
  }
}

export interface CompatibleChannelRow { id: number, name: string, allow_device_self_set: boolean, allow_emulator: boolean, allow_device: boolean, allow_dev: boolean, allow_prod: boolean, ios: boolean, android: boolean, electron: boolean, public: boolean }

export async function getCompatibleChannelsPg(
  c: Context,
  appId: string,
  platform: 'ios' | 'android' | 'electron',
  isEmulator: boolean,
  isProd: boolean,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<CompatibleChannelRow[]> {
  try {
    return await queryCompatibleChannelsPg(appId, platform, isEmulator, isProd, pgDb)
  }
  catch (e: unknown) {
    logPgError(c, 'getCompatibleChannelsPg', e)
    if (isPluginStateMiss(e))
      throw e
    return []
  }
}

/** Channels a device may list. Throws on database errors (caches must not store a failed read). */
export async function queryCompatibleChannelsPg(
  appId: string,
  platform: 'ios' | 'android' | 'electron',
  isEmulator: boolean,
  isProd: boolean,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<CompatibleChannelRow[]> {
  const state = pluginStateQueriesFor(pgDb, appId)
  if (state)
    return state.compatibleChannels(platform, isEmulator, isProd)
  const { rows: channels } = await pgDb.execute<ReyloRows['plugin.compatibleChannels']>(sql`
    SELECT id::float8 AS id, name, allow_device_self_set, allow_emulator, allow_device, allow_dev, allow_prod, ios, android, electron, public
    FROM public.channels c WHERE app_id = ${appId} AND (allow_device_self_set OR public)
      AND ${isEmulator ? sql`allow_emulator` : sql`allow_device`}
      AND ${isProd ? sql`allow_prod` : sql`allow_dev`} AND ${platformFilter(platform)}
  `)
  return channels
}
