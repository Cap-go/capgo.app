import { isRestrictedServingPolicy } from './servingRegions.ts'
import { requestServingPolicy } from './servingPolicyAdmission.ts'
import { quickError } from './hono.ts'
import type { SQL } from 'drizzle-orm'
import type { Context } from 'hono'
import type { ServingRegion } from './servingRegions.ts'
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { getRuntimeKey } from 'hono/adapter'
// @ts-types="npm:@types/pg"
import { Client, Pool } from 'pg'
import { backgroundTask, existInEnv, getEnv } from '../utils/utils.ts'
import { CacheHelper } from './cache.ts'
import { getChannelSelfOverride, isChannelSelfStoreEnabled } from './channelSelfStore.ts'
import { getClientDbRegionSB } from './geolocation.ts'
import { freshQueryArgs } from './hyperdriveFreshRead.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { isDatabaseOriginError, isReadOnlyPgConnectionRetryError } from './pg_errors.ts'
import { configureTransactionAccessMode, inheritPgAccessMode, readOnlyStartupOptions, setPgAccessMode, wrapClientReadWriteQuery, wrapPoolReadWriteQuery } from './pg_transaction_mode.ts'
import { serializePostgresError, serializePostgresLogValue } from './postgres_error.ts'
import * as schema from './postgres_schema.ts'
import { isPluginStateMiss, PluginStateMiss, pluginStateQueriesFor } from './pluginStateRegistry.ts'
import { isPluginStateServed, isPluginStateStrict, readsUseEUReplica } from './pluginStateSwitch.ts'
import { activeChannelVersionJoin, getAlias, getAppOwnerSelect, getOwnerOrgAlias, getSchemaUpdatesAlias } from './pluginStateSelects.ts'
import { withOptionalManifestSelect } from './queryHelpers.ts'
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
export type PlanAction = 'mau' | 'storage'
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

const PLAN_EXCEEDED_COLUMNS: Record<PlanAction, string> = {
  mau: 'mau_exceeded',
  storage: 'storage_exceeded',
}

export function buildPlanValidationExpression(
  actions: PlanAction[],
  ownerColumn: typeof schema.app_versions.owner_org | typeof schema.apps.owner_org,
) {
  const extraConditions = actions.map(action => ` AND ${PLAN_EXCEEDED_COLUMNS[action]} = false`).join('')
  const customerIdSubquery = sql<string | null>`(
    SELECT ${schema.orgs.customer_id}
    FROM ${schema.orgs}
    WHERE ${schema.orgs.id} = ${ownerColumn}
  )`
  // IMPORTANT: read replicas replicate table data but not views/functions.
  // Keep this expression replica-safe by relying on a replicated org flag.
  // has_usage_credits means the org currently has positive, unexpired credits.
  //
  // Backward compatibility for replicas that haven't replicated the column yet:
  // read via `to_jsonb(row)->>'has_usage_credits'` so the query still parses
  // even if the column doesn't exist. Missing column fails closed.
  //
  // Keep the subscription branch action-specific. is_good_plan also includes
  // build_time, which must not block update/upload paths when their own metrics fit.
  const hasCreditsExpression = sql`EXISTS (
    SELECT 1
    FROM ${schema.orgs}
    WHERE ${schema.orgs.id} = ${ownerColumn}
      AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
  )`
  return sql<boolean>`(${hasCreditsExpression}) OR EXISTS (
    SELECT 1
    FROM ${schema.stripe_info}
    WHERE ${schema.stripe_info.customer_id} = (
      ${customerIdSubquery}
    )
    AND (
      (${schema.stripe_info.trial_at}::date > CURRENT_DATE)
      OR ${schema.stripe_info.status} = 'succeeded'
    )
    -- A trial is limited to its plan like a subscription: exceeded flags apply to both.
    ${sql.raw(extraConditions)}
  ) OR (${customerIdSubquery} IS NULL)`
}

export function selectOne(pgClient: PluginPgClient) {
  // Use pg Pool directly to avoid Drizzle's prepared statement handling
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
    const connect = async () => {
      const nextClient = new Client({
        connectionString: dbUrl,
        application_name: `${appName}-${dbName}`,
        connectionTimeoutMillis: 10000,
        // PgBouncer/Supabase pooler doesn't support the 'options' startup parameter
        options: readOnlyOptions,
      })
      nextClient.on('error', (err: Error) => {
        cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
      })
      await nextClient.connect()
      skipEndClients.add(nextClient)
      pgClientSources.set(nextClient, dbName)
      return nextClient
    }
    const client = await connect()
    if (!readOnly && typeof client.query === 'function') {
      client.query = wrapClientReadWriteQuery(client, connect, {
        onRecover: () => cloudlogErr({
          requestId,
          message: 'Retrying standalone write after leaked read-only session',
          databaseSource: dbName,
        }),
      })
    }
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
  if (!readOnly) {
    wrapPoolReadWriteQuery(pool, () => cloudlogErr({
      requestId,
      message: 'Retrying standalone write after leaked read-only session',
      databaseSource: dbName,
    }))
  }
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

export function getDrizzleClient(db: PluginPgClient, options?: { logger?: boolean }) {
  // Keep SQL logging on by default for API/trigger diagnostics.
  // Plugin hot paths pass `{ logger: false }` to avoid per-request log CPU/volume.
  const database = configureTransactionAccessMode(drizzle({ client: db, logger: options?.logger ?? true }), db)
  const resolve = lazyPgClients.get(db)
  if (resolve) {
    // Resolve only when a transaction is requested, then use the real handle's
    // access mode and Pool checkout. A lazy proxy has neither of those itself.
    database.transaction = async (run, config) => getDrizzleClient(await resolve(), options).transaction(run, config)
  }
  return database
}

export interface ReadOnlyPgSession {
  drizzle: ReturnType<typeof getDrizzleClient>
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.channelDevice(device_id, includeManifest, includeMetadata)
  const { versionSelect, channelDevicesAlias, channelAlias, channelSelect, manifestSelect, versionAlias } = getSchemaUpdatesAlias(includeMetadata)
  const baseSelect = {
    channel_devices: {
      device_id: channelDevicesAlias.device_id,
      app_id: sql<string>`${channelDevicesAlias.app_id}`.as('cd_app_id'),
    },
    version: versionSelect,
    channels: channelSelect,
  }
  const selectShape = withOptionalManifestSelect(baseSelect, includeManifest, manifestSelect)

  const baseQuery = drizzleClient
    .select(selectShape)
    .from(channelDevicesAlias)
    .innerJoin(channelAlias, eq(channelDevicesAlias.channel_id, channelAlias.id))
    .leftJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))

  const channelDevice = baseQuery
    .where(and(
      eq(channelDevicesAlias.device_id, device_id),
      eq(channelDevicesAlias.app_id, app_id),
      or(isNull(channelAlias.version), isNotNull(versionAlias.id)),
    ))
    .groupBy(channelDevicesAlias.device_id, channelDevicesAlias.app_id, channelAlias.id, versionAlias.id)
    .limit(1)

  return channelDevice.then(data => data.at(0))
}

export async function getEffectiveDeviceChannelNamePostgres(
  c: Context,
  app_id: string,
  device_id: string,
  fallbackChannelName: string | null | undefined,
  platform: string,
  hasChannelDeviceOverrides: boolean,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  options: { edgeCache?: boolean } = {},
) {
  const fallback = typeof fallbackChannelName === 'string' && fallbackChannelName.trim() !== ''
    ? fallbackChannelName.trim()
    : null
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  const { channelDevicesAlias, channelAlias } = getAlias()
  const platformQuery = platform === 'android' ? channelAlias.android : platform === 'electron' ? channelAlias.electron : channelAlias.ios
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
    const channelQuery = drizzleClient
      .select({ id: channelAlias.id, name: channelAlias.name })
      .from(channelAlias)
      .where(and(
        eq(channelAlias.app_id, app_id),
        eq(channelAlias.id, channelId),
        eq(platformQuery, true),
        or(
          eq(channelAlias.public, true),
          eq(channelAlias.allow_device_self_set, true),
        ),
      ))
      .limit(1)

    const channel = await channelQuery.then(data => data.at(0))
    return channel?.name ? channel : null
  }
  const getChannelById = (channelId: number) => appLevel('effective_by_id', { id: String(channelId) }, () => loadChannelById(channelId))

  if (isChannelSelfStoreEnabled(c as any)) {
    const storedOverride = await getChannelSelfOverride(c as any, app_id, device_id.toLowerCase())
    if (storedOverride?.channel_id.id) {
      const channel = await getChannelById(storedOverride.channel_id.id)
      if (channel?.name)
        return channel
    }
  }

  if (hasChannelDeviceOverrides) {
    const channelQuery = state
      ? null
      : drizzleClient
          .select({ id: channelAlias.id, name: channelAlias.name })
          .from(channelDevicesAlias)
          .innerJoin(channelAlias, and(eq(channelDevicesAlias.channel_id, channelAlias.id), eq(channelAlias.app_id, app_id)))
          .where(and(eq(channelDevicesAlias.device_id, device_id), eq(channelDevicesAlias.app_id, app_id)))
          .limit(1)

    const channel = state
      ? await state.effectiveOverrideChannel(device_id)
      : await channelQuery!.then(data => data.at(0))
    if (channel?.name)
      return channel
  }
  const loadChannelByName = async (channelName: string | null) => {
    if (state) {
      const channel = await state.effectiveChannelByName(channelName, platform)
      return channel?.name ? channel : null
    }
    const channelQuery = drizzleClient
      .select({ id: channelAlias.id, name: channelAlias.name })
      .from(channelAlias)
      .where(
        channelName
          ? and(
              eq(channelAlias.app_id, app_id),
              eq(channelAlias.name, channelName),
              eq(platformQuery, true),
              or(
                eq(channelAlias.public, true),
                eq(channelAlias.allow_device_self_set, true),
              ),
            )
          : and(
              eq(channelAlias.public, true),
              eq(channelAlias.app_id, app_id),
              eq(platformQuery, true),
            ),
      )
      .orderBy(channelAlias.name, channelAlias.id)
      .limit(1)

    const channel = await channelQuery.then(data => data.at(0))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.channelById(channelId, includeManifest, includeMetadata)
  const { versionSelect, channelAlias, channelSelect, manifestSelect, versionAlias } = getSchemaUpdatesAlias(includeMetadata)
  const baseSelect = {
    version: versionSelect,
    channels: channelSelect,
  }
  const selectShape = withOptionalManifestSelect(baseSelect, includeManifest, manifestSelect)

  const baseQuery = drizzleClient
    .select(selectShape)
    .from(channelAlias)
    .innerJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))

  const channel = baseQuery
    .where(and(
      eq(channelAlias.app_id, app_id),
      eq(channelAlias.id, channelId),
    ))
    .groupBy(channelAlias.id, versionAlias.id)
    .limit(1)

  return channel.then(data => data.at(0))
}

export function requestInfosChannelPostgres(
  c: Context,
  platform: string,
  app_id: string,
  defaultChannel: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeManifest: boolean,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.defaultChannel(platform, defaultChannel, includeManifest, includeMetadata)
  const { versionSelect, channelAlias, channelSelect, manifestSelect, versionAlias } = getSchemaUpdatesAlias(includeMetadata)
  let platformQuery = channelAlias.ios
  if (platform === 'android')
    platformQuery = channelAlias.android
  else if (platform === 'electron')
    platformQuery = channelAlias.electron
  const baseSelect = {
    version: versionSelect,
    channels: channelSelect,
  }
  const selectShape = withOptionalManifestSelect(baseSelect, includeManifest, manifestSelect)

  const baseQuery = drizzleClient
    .select(selectShape)
    .from(channelAlias)
    .leftJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))

  const channelQuery = baseQuery
    .where(and(
      defaultChannel
        ? and(
            eq(channelAlias.app_id, app_id),
            eq(channelAlias.name, defaultChannel),
            eq(platformQuery, true),
            or(
              eq(channelAlias.public, true),
              eq(channelAlias.allow_device_self_set, true),
            ),
          )
        : and(
            eq(channelAlias.public, true),
            eq(channelAlias.app_id, app_id),
            eq(platformQuery, true),
          ),
      or(isNull(channelAlias.version), isNotNull(versionAlias.id)),
    ))
    .groupBy(channelAlias.id, versionAlias.id)
    .orderBy(channelAlias.name, channelAlias.id)
    .limit(1)
  const channel = channelQuery.then(data => data.at(0))

  return channel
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  appId?: string,
): Promise<ManifestRow[]> {
  const state = pluginStateQueriesFor(drizzleClient, appId)
  if (state)
    return state.manifestEntries(versionId)
  // Cache raw rows by version id (not final download URLs — those embed device_id).
  const helper = new CacheHelper(c)
  const cacheKey = helper.buildRequest(MANIFEST_ROWS_CACHE_PATH, { version_id: String(versionId) })
  const cached = await helper.matchJson<ManifestRow[]>(cacheKey)
  if (cached)
    return cached

  const rows = await retryOnRecoveryConflict(c, 'manifest_entries', async () => {
    const result = await drizzleClient.execute<VersionManifestRow>(versionManifestRowsSql(sql`${versionId}::bigint`))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.channelByIdRollout(channelId, includeMetadata)
  const { versionSelect, rolloutVersionSelect, channelAlias, channelSelect, versionAlias, rolloutVersionAlias } = getSchemaUpdatesAlias(includeMetadata)
  const channel = drizzleClient
    .select({
      version: versionSelect,
      rolloutVersion: rolloutVersionSelect,
      channels: channelSelect,
    })
    .from(channelAlias)
    .leftJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))
    .leftJoin(rolloutVersionAlias, activeChannelVersionJoin(channelAlias.rollout_version, rolloutVersionAlias, channelAlias.app_id))
    .where(and(
      eq(channelAlias.app_id, app_id),
      eq(channelAlias.id, channelId),
      or(isNull(channelAlias.version), isNotNull(versionAlias.id)),
    ))
    .limit(1)

  return channel.then(data => data.at(0))
}

export function requestInfosChannelDevicePostgresRollout(
  c: Context,
  app_id: string,
  device_id: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.channelDeviceRollout(device_id, includeMetadata)
  const { versionSelect, rolloutVersionSelect, channelDevicesAlias, channelAlias, channelSelect, versionAlias, rolloutVersionAlias } = getSchemaUpdatesAlias(includeMetadata)
  const channelDevice = drizzleClient
    .select({
      version: versionSelect,
      rolloutVersion: rolloutVersionSelect,
      channels: channelSelect,
    })
    .from(channelDevicesAlias)
    .innerJoin(channelAlias, eq(channelDevicesAlias.channel_id, channelAlias.id))
    .leftJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))
    .leftJoin(rolloutVersionAlias, activeChannelVersionJoin(channelAlias.rollout_version, rolloutVersionAlias, channelAlias.app_id))
    .where(and(
      eq(channelDevicesAlias.device_id, device_id),
      eq(channelDevicesAlias.app_id, app_id),
      or(isNull(channelAlias.version), isNotNull(versionAlias.id)),
    ))
    .limit(1)

  return channelDevice.then(data => data.at(0))
}

export function requestInfosChannelPostgresRollout(
  c: Context,
  platform: string,
  app_id: string,
  defaultChannel: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeMetadata = false,
) {
  const state = pluginStateQueriesFor(drizzleClient, app_id)
  if (state)
    return state.defaultChannelRollout(platform, defaultChannel, includeMetadata)
  const { versionSelect, rolloutVersionSelect, channelAlias, channelSelect, versionAlias, rolloutVersionAlias } = getSchemaUpdatesAlias(includeMetadata)
  const platformQuery = platform === 'android' ? channelAlias.android : platform === 'electron' ? channelAlias.electron : channelAlias.ios

  const channelFilter = defaultChannel
    ? and(
        eq(channelAlias.app_id, app_id),
        eq(channelAlias.name, defaultChannel),
        eq(platformQuery, true),
        or(
          eq(channelAlias.public, true),
          eq(channelAlias.allow_device_self_set, true),
        ),
      )
    : and(
        eq(channelAlias.public, true),
        eq(channelAlias.app_id, app_id),
        eq(platformQuery, true),
      )

  const channelQuery = drizzleClient
    .select({
      version: versionSelect,
      rolloutVersion: rolloutVersionSelect,
      channels: channelSelect,
    })
    .from(channelAlias)
    .leftJoin(versionAlias, activeChannelVersionJoin(channelAlias.version, versionAlias))
    .leftJoin(rolloutVersionAlias, activeChannelVersionJoin(channelAlias.rollout_version, rolloutVersionAlias, channelAlias.app_id))
    .where(and(
      channelFilter,
      or(isNull(channelAlias.version), isNotNull(versionAlias.id)),
    ))
    .orderBy(channelAlias.name, channelAlias.id)
    .limit(1)

  return channelQuery.then(data => data.at(0))
}

async function resolveRolloutChannelDataPostgres(
  c: Context,
  channelData: any,
  appId: string,
  deviceId: string,
  currentVersionName: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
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
    ? await requestManifestEntriesPostgres(c, selectedVersion.id, drizzleClient, appId)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>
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
    drizzleClient,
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
      deviceClient: typeof drizzleClient,
      channelClient: typeof drizzleClient,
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
        if (needsParallelClients && getRuntimeKey() === 'workerd' && !pluginStateQueriesFor(drizzleClient, app_id)) {
          try {
            if (loadDefaultChannel) {
              // Lazy: a default channel served from the edge cache never connects.
              const lazyParallelClient = createLazyPgClient(c, true)
              try {
                return await runPair(drizzleClient, getDrizzleClient(lazyParallelClient.client, { logger: false }))
              }
              finally {
                await lazyParallelClient.close()
              }
            }
            const parallelClient = await getPgClient(c, true)
            try {
              const drizzleParallel = getDrizzleClient(parallelClient, { logger: false })
              return await runPair(drizzleClient, drizzleParallel)
            }
            finally {
              await closeClient(c, parallelClient)
            }
          }
          catch {
            // Latency opt only — fall back to serial queries on the primary client.
          }
        }
        return await runPair(drizzleClient, drizzleClient)
      }
      catch (e) {
        logPgError(c, 'requestInfosPostgres', e)
        throw e
      }
    })()
  }

  let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgresRollout> | ReturnType<typeof requestInfosChannelDevicePostgresRollout> | Promise<null>
  if (typeof channelSelfOverrideChannelId === 'number') {
    channelDevice = requestInfosChannelByIdPostgresRollout(c, app_id, channelSelfOverrideChannelId, drizzleClient, includeMetadata)
  }
  else if (shouldQueryChannelOverride) {
    channelDevice = requestInfosChannelDevicePostgresRollout(c, app_id, device_id, drizzleClient, includeMetadata)
  }
  else {
    channelDevice = Promise.resolve(null)
  }
  const loadRolloutChannel = () => requestInfosChannelPostgresRollout(c, platform, app_id, defaultChannel, drizzleClient, includeMetadata)
  const channel = loadDefaultChannel ? loadDefaultChannel('rollout', loadRolloutChannel) : loadRolloutChannel()

  return Promise.all([channelDevice, channel])
    .then(async ([channelOverride, channelData]) => {
      const resolvedChannelOverride = await resolveRolloutChannelDataPostgres(c, channelOverride, app_id, device_id, currentVersionName, drizzleClient, shouldFetchManifest)
      const resolvedChannelData = resolvedChannelOverride
        ? channelData
        : await resolveRolloutChannelDataPostgres(c, channelData, app_id, device_id, currentVersionName, drizzleClient, shouldFetchManifest)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  actions: PlanAction[] = [],
  options: { includeTrialAt?: boolean } = {},
): Promise<AppOwnerPostgresResult | null> {
  if (actions.length === 0)
    return null
  const state = pluginStateQueriesFor(drizzleClient, appId)
  if (state)
    return finishAppOwnerRow(c, appId, await state.appOwner(actions, options.includeTrialAt === true))
  const orgAlias = getOwnerOrgAlias()
  const { owner_org: ownerOrgColumn, ...ownerColumns } = getAppOwnerSelect(orgAlias)
  const planExpression = buildPlanValidationExpression(actions, schema.apps.owner_org)
  // Only the edge cache needs it (a constant NULL keeps the plain query shape).
  const planTrialAt = options.includeTrialAt
    ? sql<string | null>`(
        SELECT ${schema.stripe_info.trial_at}
        FROM ${schema.stripe_info}
        WHERE ${schema.stripe_info.customer_id} = (
          SELECT ${schema.orgs.customer_id} FROM ${schema.orgs} WHERE ${schema.orgs.id} = ${schema.apps.owner_org}
        )
      )`
    : sql<string | null>`NULL`

  const appOwner = await drizzleClient
    .select({
      owner_org: ownerOrgColumn,
      plan_valid: planExpression,
      plan_trial_at: planTrialAt,
      ...ownerColumns,
    })
    .from(schema.apps)
    .where(eq(schema.apps.app_id, appId))
    .leftJoin(orgAlias, eq(schema.apps.owner_org, orgAlias.id))
    .limit(1)
    .then(data => data[0])

  if (!appOwner)
    recordMissingAppRead(c, appId, (drizzleClient as { $client?: object }).$client)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  actions: PlanAction[] = [],
  options: { includeTrialAt?: boolean, rethrowReadOnlyConnectionErrors?: boolean } = {},
): Promise<AppOwnerPostgresResult | null> {
  try {
    return await queryAppOwnerPostgres(c, appId, drizzleClient, actions, options)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<AppBlockProviderInfraRequestsLookup> {
  try {
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return await state.blockProviderInfraRequests()
    const app = await drizzleClient
      .select({
        block_provider_infra_requests: schema.apps.block_provider_infra_requests,
      })
      .from(schema.apps)
      .where(eq(schema.apps.app_id, appId))
      .limit(1)
      .then(data => data[0])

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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ id: number, owner_org: string } | null> {
  const state = pluginStateQueriesFor(drizzleClient, appId)
  if (state)
    return state.appVersion(versionName, allowedDeleted)
  const deletedConditions: ReturnType<typeof eq>[] = []
  if (allowedDeleted !== undefined)
    deletedConditions.push(eq(schema.app_versions.deleted, allowedDeleted))

  const appVersion = await drizzleClient
    .select({
      id: schema.app_versions.id,
      owner_org: schema.app_versions.owner_org,
    })
    .from(schema.app_versions)
    .where(and(
      eq(schema.app_versions.app_id, appId),
      eq(schema.app_versions.name, versionName),
      ...deletedConditions,
    ))
    .limit(1)
    .then(data => data[0])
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<AppVersionLookup> {
  try {
    return { value: await queryAppVersionPostgres(appId, versionName, allowedDeleted, drizzleClient), failed: false }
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ id: number, owner_org: string } | null> {
  return (await lookupAppVersionPostgres(c, appId, versionName, allowedDeleted, drizzleClient)).value
}

export async function getAppVersionsByAppIdPg(
  c: Context,
  appId: string,
  versionName: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  actions: PlanAction[] = [],
): Promise<{ id: number, owner_org: string, name: string, plan_valid: boolean }[]> {
  try {
    if (actions.length === 0)
      return []
    const planExpression = buildPlanValidationExpression(actions, schema.app_versions.owner_org)
    const versions = await drizzleClient
      .select({
        id: schema.app_versions.id,
        owner_org: schema.app_versions.owner_org,
        name: schema.app_versions.name,
        plan_valid: planExpression,
      })
      .from(schema.app_versions)
      .where(and(
        eq(schema.app_versions.app_id, appId),
        or(eq(schema.app_versions.name, versionName), eq(schema.app_versions.name, 'builtin')),
      ))
      .limit(2)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  limit: number,
): Promise<string[] | null> {
  try {
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return await state.overriddenDeviceIds(limit)
    const rows = await drizzleClient
      .select({ device_id: schema.channel_devices.device_id })
      .from(schema.channel_devices)
      .where(eq(schema.channel_devices.app_id, appId))
      .limit(limit + 1)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ app_id: string, device_id: string, channel_id: { id: number, allow_device_self_set: boolean, name: string } } | null> {
  try {
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return await state.channelDeviceOverride(deviceId)
    const result = await drizzleClient
      .select({
        app_id: schema.channel_devices.app_id,
        device_id: schema.channel_devices.device_id,
        channel_id: schema.channels.id,
        allow_device_self_set: schema.channels.allow_device_self_set,
        name: schema.channels.name,
      })
      .from(schema.channel_devices)
      .leftJoin(schema.channels, eq(schema.channel_devices.channel_id, schema.channels.id))
      .where(and(
        eq(schema.channel_devices.app_id, appId),
        eq(schema.channel_devices.device_id, deviceId),
      ))
      .limit(1)
      .then(data => data[0])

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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  stateFilter: { name: string } | { id: number },
): Promise<ChannelLookupResult | null> {
  const state = pluginStateQueriesFor(drizzleClient, appId)
  if (state)
    return state.channelLookup(stateFilter)
  const channel = await drizzleClient
    .select({
      id: schema.channels.id,
      name: schema.channels.name,
      allow_device_self_set: schema.channels.allow_device_self_set,
      public: schema.channels.public,
      owner_org: schema.channels.owner_org,
    })
    .from(schema.channels)
    .where(and(
      eq(schema.channels.app_id, appId),
      channelFilter,
    ))
    .limit(1)
    .then(data => data[0])
  return channel ?? null
}

/** Channel by name. Throws on database errors (caches must not store a failed read as missing). */
export function queryChannelByNamePg(
  appId: string,
  channelName: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<ChannelLookupResult | null> {
  return queryChannelByPg(appId, eq(schema.channels.name, channelName), drizzleClient, { name: channelName })
}

async function getChannelByPg(
  c: Context,
  appId: string,
  channelFilter: SQL,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  logName: string,
  stateFilter: { name: string } | { id: number },
): Promise<ChannelLookupResult | null> {
  try {
    return await queryChannelByPg(appId, channelFilter, drizzleClient, stateFilter)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, eq(schema.channels.name, channelName), drizzleClient, 'getChannelByNamePg', { name: channelName })
}

export async function getChannelByIdPg(
  c: Context,
  appId: string,
  channelId: number,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, eq(schema.channels.id, channelId), drizzleClient, 'getChannelByIdPg', { id: channelId })
}

export async function getMainChannelsPg(
  c: Context,
  appId: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ name: string, ios: boolean, android: boolean, electron: boolean }[]> {
  try {
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return await state.mainChannels()
    const channels = await drizzleClient
      .select({
        name: schema.channels.name,
        ios: schema.channels.ios,
        android: schema.channels.android,
        electron: schema.channels.electron,
      })
      .from(schema.channels)
      .where(and(
        eq(schema.channels.app_id, appId),
        eq(schema.channels.public, true),
      ))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<boolean> {
  try {
    await drizzleClient
      .delete(schema.channel_devices)
      .where(and(
        eq(schema.channel_devices.app_id, appId),
        eq(schema.channel_devices.device_id, deviceId),
      ))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<boolean> {
  try {
    await drizzleClient
      .insert(schema.channel_devices)
      .values({
        device_id: data.device_id,
        channel_id: data.channel_id,
        app_id: data.app_id,
        owner_org: data.owner_org,
        // Only /channel_self writes here: self-set overrides expire after 90 days
        // without a refresh (cleanup_old_channel_devices), console/API ones never do.
        is_self_set: true,
      })
      .onConflictDoUpdate({
        target: [schema.channel_devices.device_id, schema.channel_devices.app_id],
        set: {
          channel_id: data.channel_id,
          is_self_set: true,
          updated_at: new Date(),
        },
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ id: number, name: string, ios: boolean, android: boolean, electron: boolean, public: boolean }[]> {
  try {
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return await state.channels(condition)
    const whereConditions = [eq(schema.channels.app_id, appId)]

    if ('defaultChannel' in condition && condition.defaultChannel) {
      whereConditions.push(eq(schema.channels.name, condition.defaultChannel))
    }
    else if ('public' in condition) {
      whereConditions.push(eq(schema.channels.public, condition.public))
    }

    const channels = await drizzleClient
      .select({
        id: schema.channels.id,
        name: schema.channels.name,
        ios: schema.channels.ios,
        android: schema.channels.android,
        electron: schema.channels.electron,
        public: schema.channels.public,
      })
      .from(schema.channels)
      .where(and(...whereConditions))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  actions: PlanAction[] = [],
): Promise<{ owner_org: string, plan_valid: boolean } | null> {
  try {
    if (actions.length === 0)
      return null
    const state = pluginStateQueriesFor(drizzleClient, appId)
    if (state)
      return (await state.appById(actions)) as { owner_org: string, plan_valid: boolean } | null
    const planExpression = buildPlanValidationExpression(actions, schema.apps.owner_org)
    const app = await drizzleClient
      .select({
        owner_org: schema.apps.owner_org,
        plan_valid: planExpression,
      })
      .from(schema.apps)
      .where(eq(schema.apps.app_id, appId))
      .limit(1)
      .then(data => data[0])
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<CompatibleChannelRow[]> {
  try {
    return await queryCompatibleChannelsPg(appId, platform, isEmulator, isProd, drizzleClient)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<CompatibleChannelRow[]> {
  const state = pluginStateQueriesFor(drizzleClient, appId)
  if (state)
    return state.compatibleChannels(platform, isEmulator, isProd)
  const deviceCondition = isEmulator
    ? eq(schema.channels.allow_emulator, true)
    : eq(schema.channels.allow_device, true)
  const buildCondition = isProd
    ? eq(schema.channels.allow_prod, true)
    : eq(schema.channels.allow_dev, true)
  let platformColumn = schema.channels.android
  if (platform === 'ios')
    platformColumn = schema.channels.ios
  else if (platform === 'electron')
    platformColumn = schema.channels.electron
  const channels = await drizzleClient
    .select({
      id: schema.channels.id,
      name: schema.channels.name,
      allow_device_self_set: schema.channels.allow_device_self_set,
      allow_emulator: schema.channels.allow_emulator,
      allow_device: schema.channels.allow_device,
      allow_dev: schema.channels.allow_dev,
      allow_prod: schema.channels.allow_prod,
      ios: schema.channels.ios,
      android: schema.channels.android,
      electron: schema.channels.electron,
      public: schema.channels.public,
    })
    .from(schema.channels)
    .where(and(
      eq(schema.channels.app_id, appId),
      or(eq(schema.channels.allow_device_self_set, true), eq(schema.channels.public, true)),
      deviceCondition,
      buildCondition,
      eq(platformColumn, true),
    ))
  return channels
}
