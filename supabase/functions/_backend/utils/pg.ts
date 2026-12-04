import type { SQL } from 'drizzle-orm'
import type { Context } from 'hono'
import type { PoolClient } from 'pg'
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { alias } from 'drizzle-orm/pg-core'
import { getRuntimeKey } from 'hono/adapter'
// @ts-types="npm:@types/pg"
import { Client, Pool } from 'pg'
import { replicationLagSecondsFromQueryRow } from '../plugin_runtime/utils/replicaFreshness.ts'
import { BEGIN_WRITE_TRANSACTION_SQL, configureTransactionAccessMode, getPgAccessMode, inheritPgAccessMode, readOnlyStartupOptions, setPgAccessMode, TRANSACTION_IDLE_TIMEOUT_MS, wrapClientReadWriteQuery, wrapPoolReadWriteQuery } from '../plugin_runtime/utils/pg_transaction_mode.ts'
export { BEGIN_WRITE_TRANSACTION_SQL, TRANSACTION_IDLE_TIMEOUT_MS } from '../plugin_runtime/utils/pg_transaction_mode.ts'
import { serializePostgresError } from '../plugin_runtime/utils/postgres_error.ts'
import { backgroundTask, existInEnv, getEnv } from '../utils/utils.ts'
import { CacheHelper } from './cache.ts'
import { getChannelSelfOverride, isChannelSelfStoreEnabled } from './channelSelfStore.ts'
import { getDoRequestScope } from './do_request_scope.ts'
import { CapgoDrizzleQueryLogger } from './drizzle_query_logger.ts'
import { getClientDbRegionSB } from './geolocation.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import * as schema from './postgres_schema.ts'
import { withOptionalManifestSelect } from './queryHelpers.ts'
import { resolveRolloutDecision } from './rollout.ts'
import { shouldRequireReadReplica, shouldSkipDirectHyperdriveFallback } from './supabase_write_guard.ts'
import type { VersionManifestRow } from './version_manifest_sql.ts'
import { completeVersionManifest, versionManifestJsonSql, versionManifestRowsSql } from './version_manifest_sql.ts'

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
 * On workerd, Hyperdrive wants a fresh `pg.Client` per request and never `end()`, so before this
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

function returnIdleHyperdriveClient(request: object, key: string, client: Client): void {
  if (!isReusableHyperdriveClient(client))
    return
  let byKey = idleHyperdriveClients.get(request)
  if (!byKey) {
    byKey = new Map()
    idleHyperdriveClients.set(request, byKey)
  }
  const idle = byKey.get(key) ?? []
  idle.push(client)
  byKey.set(key, idle)
}

function buildHyperdriveRecoveryOptions(c: Context, key: string, dbName: string) {
  return {
    onRecover: () => cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Retrying standalone write after leaked read-only session',
      databaseSource: dbName,
    }),
    onRetryClientDone: (retryClient: Client, broken: boolean) => {
      if (broken)
        brokenHyperdriveClients.add(retryClient)
      else
        returnIdleHyperdriveClient(c, key, retryClient)
    },
  }
}

function buildDetachedHyperdriveQuery(
  lease: HyperdriveLease,
  connect: () => Promise<Client>,
  readOnly: boolean,
  recoveryOptions: ReturnType<typeof buildHyperdriveRecoveryOptions>,
) {
  return async (...args: unknown[]) => {
    lease.detached ??= connect()
    const detached = await lease.detached
    const queryFn = !readOnly && typeof detached.query === 'function'
      ? wrapClientReadWriteQuery(detached, connect, recoveryOptions)
      : detached.query.bind(detached)
    return (queryFn as (...queryArgs: unknown[]) => unknown)(...args)
  }
}

function leaseHyperdriveClient(
  c: Context,
  key: string,
  client: Client,
  connect: () => Promise<Client>,
  readOnly: boolean,
  dbName: string,
): Client {
  const lease: HyperdriveLease = { client, key, request: c, revoked: false }
  const recoveryOptions = buildHyperdriveRecoveryOptions(c, key, dbName)
  const originalQuery = client.query
  const activeQuery = !readOnly && typeof originalQuery === 'function'
    ? wrapClientReadWriteQuery(client, connect, recoveryOptions)
    : null
  const detachedQuery = buildDetachedHyperdriveQuery(lease, connect, readOnly, recoveryOptions)
  const handle = new Proxy(client, {
    get(target, prop) {
      if (prop === 'query') {
        if (lease.revoked)
          return detachedQuery
        if (activeQuery && target.query === originalQuery)
          return activeQuery
        if (!readOnly && typeof target.query === 'function')
          return wrapClientReadWriteQuery(target, connect, recoveryOptions)
      }
      // Methods run with the handle as `this`; pg.Client has no private fields and every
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
  returnIdleHyperdriveClient(lease.request, lease.key, lease.client)
  return true
}

/**
 * Postgres refuses new connections with 53300 when max_connections is reached. PostgREST queued
 * requests on its own fixed pool instead, so on a direct connection (no Hyperdrive or pooler in
 * front) back off and retry the checkout briefly rather than failing the request. pg-pool creates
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
  if (skipEndClients.has(pg))
    return pg as Client
  const client = await (pg as Pool).connect()
  inheritPgAccessMode(pg, client)
  return client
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
export type PlanAction = 'mau' | 'storage'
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

export function selectOne(pgClient: PgClient) {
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
 * Replica lag SQL: logical subscriber (pg_stat_subscription) or physical
 * standby (replay position / timestamp). Same query as
 * plugin_runtime/utils/replicaFreshness.ts, duplicated on purpose (runtime
 * isolation, see plugin_runtime/README.md): keep both in sync.
 */
const REPLICA_LAG_QUERY = `
  WITH upstream_lag AS (
    SELECT CASE
      WHEN pg_is_in_recovery() THEN
        CASE
          WHEN pg_last_wal_receive_lsn() IS NOT NULL
            AND pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()
            AND EXISTS (SELECT 1 FROM pg_stat_wal_receiver WHERE pid IS NOT NULL AND (status IS NULL OR status = 'streaming'))
            THEN 0::double precision
          ELSE EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp()))
        END
      ELSE (
        SELECT MAX(EXTRACT(EPOCH FROM (now() - last_msg_receipt_time)))
        FROM pg_stat_subscription
        WHERE last_msg_receipt_time IS NOT NULL
      )
    END AS lag_seconds
  ),
  primary_commit_lag AS (
    SELECT EXTRACT(EPOCH FROM (now() - committed_at)) AS lag_seconds
    FROM public.read_replica_commit_marker
    WHERE id = 1
  )
  SELECT
    (SELECT lag_seconds FROM upstream_lag) AS upstream_lag_seconds,
    (SELECT lag_seconds FROM primary_commit_lag) AS primary_commit_lag_seconds
`

/**
 * Query replication lag from the REPLICA database (see REPLICA_LAG_QUERY:
 * logical subscriber and physical standbys). Uses the existing pool - no new
 * connections.
 */
async function queryReplicaLag(c: Context, pool: Pool): Promise<ReplicationLagStatus> {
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
 * - New `pg.Client` inside each request. Never create/cache Client/Pool in global scope.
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
      getDoRequestScope(c)?.onEnd(() => client.end())
      client.on('error', (err: Error) => {
        brokenHyperdriveClients.add(client)
        cloudlogErr({ requestId, message: 'PG Client Error', databaseSource: dbName, error: serializePostgresError(err) })
      })
      client.on('end', () => brokenHyperdriveClients.add(client))
      await client.connect()
      skipEndClients.add(client)
      return client
    }
    const client = takeIdleHyperdriveClient(c, sharedPoolKey) ?? await connect()
    return setPgAccessMode(leaseHyperdriveClient(c, sharedPoolKey, client, connect, readOnly, dbName), readOnly)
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

  const modedPool = setPgAccessMode(pool, readOnly)
  if (!readOnly) {
    wrapPoolReadWriteQuery(pool, () => cloudlogErr({
      requestId,
      message: 'Retrying standalone write after leaked read-only session',
      databaseSource: dbName,
    }))
  }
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

// One simple query: BEGIN plus the timeouts, and any trusted setup that must
// share that round trip. appendSql is server-built SQL, never a console filter.
export function transactionBeginSql(accessMode: 'read only' | 'read write', appendSql?: string): string {
  const begin = accessMode === 'read only' ? 'BEGIN READ ONLY' : 'BEGIN READ WRITE'
  const statement = `${begin}; SET LOCAL statement_timeout = 10000; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`
  if (!appendSql)
    return statement
  return `${statement}; ${appendSql}`
}

export async function withPgTransaction<T>(pgPool: PgClient, run: (client: PgQueryClient) => Promise<T>, options?: { appendSql?: string }): Promise<T> {
  const client = await checkoutPgClient(pgPool)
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
      await client.query('ROLLBACK').catch(() => {})
      throw error
    }
  }
  finally {
    releasePgClient(pgPool, client)
  }
}

const capgoDrizzleQueryLogger = new CapgoDrizzleQueryLogger()

export function getDrizzleClient(db: PgClient | PgQueryClient, options?: { logger?: boolean }) {
  // Keep SQL logging on by default for API/trigger diagnostics.
  // Plugin hot paths pass `{ logger: false }` to avoid per-request log CPU/volume.
  const enableLogger = options?.logger ?? true
  return configureTransactionAccessMode(drizzle({ client: db, logger: enableLogger ? capgoDrizzleQueryLogger : false }), db)
}

// Keep the original driver cause, not just Drizzle's "Failed query" wrapper.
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

export function getAlias() {
  const versionAlias = alias(schema.app_versions, 'version')
  const rolloutVersionAlias = alias(schema.app_versions, 'rollout_version')
  const channelDevicesAlias = alias(schema.channel_devices, 'channel_devices')
  const channelAlias = alias(schema.channels, 'channels')
  return { versionAlias, rolloutVersionAlias, channelDevicesAlias, channelAlias }
}

function getVersionSelect(
  versionAlias: any,
  prefix: string,
  includeMetadata = false,
  channelVersionColumn?: any,
) {
  const versionSelect: any = {
    id: sql<number | null>`${versionAlias.id}`.as(`${prefix}id`),
    name: channelVersionColumn
      ? sql<string>`CASE WHEN ${channelVersionColumn} IS NULL THEN 'builtin' ELSE ${versionAlias.name} END`.as(`${prefix}name`)
      : sql<string>`${versionAlias.name}`.as(`${prefix}name`),
    checksum: sql<string | null>`${versionAlias.checksum}`.as(`${prefix}checksum`),
    session_key: sql<string | null>`${versionAlias.session_key}`.as(`${prefix}session_key`),
    key_id: sql<string | null>`${versionAlias.key_id}`.as(`${prefix}key_id`),
    storage_provider: sql<string>`COALESCE(${versionAlias.storage_provider}, 'r2')`.as(`${prefix}storage_provider`),
    external_url: sql<string | null>`${versionAlias.external_url}`.as(`${prefix}external_url`),
    min_update_version: sql<string | null>`${versionAlias.min_update_version}`.as(`${prefix}minUpdateVersion`),
    manifest_count: sql<number>`${versionAlias.manifest_count}`.as(`${prefix}manifest_count`),
    r2_path: sql`${versionAlias.r2_path}`.mapWith(versionAlias.r2_path).as(`${prefix}r2_path`),
    deleted: sql<boolean>`COALESCE(${versionAlias.deleted}, false)`.as(`${prefix}deleted`),
    deleted_at: sql<string | null>`${versionAlias.deleted_at}`.as(`${prefix}deleted_at`),
  }

  if (includeMetadata) {
    versionSelect.link = sql<string | null>`${versionAlias.link}`.as(`${prefix}link`)
    versionSelect.comment = sql<string | null>`${versionAlias.comment}`.as(`${prefix}comment`)
  }

  return versionSelect
}

function getSchemaUpdatesAlias(includeMetadata = false) {
  const { versionAlias, rolloutVersionAlias, channelDevicesAlias, channelAlias } = getAlias()
  const versionSelect = getVersionSelect(versionAlias, 'v', includeMetadata, channelAlias.version)
  const rolloutVersionSelect = getVersionSelect(rolloutVersionAlias, 'rv', includeMetadata)
  const channelSelect = {
    id: channelAlias.id,
    name: channelAlias.name,
    app_id: channelAlias.app_id,
    allow_dev: channelAlias.allow_dev,
    allow_prod: channelAlias.allow_prod,
    allow_emulator: channelAlias.allow_emulator,
    allow_device: channelAlias.allow_device,
    disable_auto_update_under_native: channelAlias.disable_auto_update_under_native,
    disable_auto_update: channelAlias.disable_auto_update,
    update_package: channelAlias.update_package,
    ios: channelAlias.ios,
    android: channelAlias.android,
    electron: channelAlias.electron,
    allow_device_self_set: channelAlias.allow_device_self_set,
    public: channelAlias.public,
    rollout_version: channelAlias.rollout_version,
    rollout_percentage_bps: channelAlias.rollout_percentage_bps,
    rollout_enabled: channelAlias.rollout_enabled,
    rollout_id: channelAlias.rollout_id,
    rollout_paused_at: channelAlias.rollout_paused_at,
    rollout_pause_reason: channelAlias.rollout_pause_reason,
    rollout_cache_ttl_seconds: channelAlias.rollout_cache_ttl_seconds,
    paused_at: channelAlias.paused_at,
  }
  const manifestSelect = versionManifestJsonSql(versionAlias.id)
  return { versionSelect, rolloutVersionSelect, channelDevicesAlias, channelAlias, channelSelect, manifestSelect, versionAlias, rolloutVersionAlias }
}

function activeChannelVersionJoin(
  channelVersionColumn: any,
  versionAlias: any,
  channelAppIdColumn?: any,
) {
  const conditions = [
    eq(channelVersionColumn, versionAlias.id),
    or(
      and(eq(versionAlias.deleted, false), isNull(versionAlias.deleted_at)),
      eq(versionAlias.name, 'builtin'),
    ),
  ]

  if (channelAppIdColumn)
    conditions.push(eq(versionAlias.app_id, channelAppIdColumn))

  return and(...conditions)
}

export function requestInfosChannelDevicePostgres(
  c: Context,
  app_id: string,
  device_id: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeManifest: boolean,
  includeMetadata = false,
) {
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
  cloudlog({ requestId: c.get('requestId'), message: 'channelDevice Query:', channelDeviceQuery: channelDevice.toSQL() })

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
) {
  const fallback = typeof fallbackChannelName === 'string' && fallbackChannelName.trim() !== ''
    ? fallbackChannelName.trim()
    : null
  const { channelDevicesAlias, channelAlias } = getAlias()
  const platformQuery = platform === 'android' ? channelAlias.android : platform === 'electron' ? channelAlias.electron : channelAlias.ios

  const getChannelById = async (channelId: number) => {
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

    cloudlog({ requestId: c.get('requestId'), message: 'stats channel self override Query:', channelQuery: channelQuery.toSQL() })
    const channel = await channelQuery.then(data => data.at(0))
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
    const channelQuery = drizzleClient
      .select({ id: channelAlias.id, name: channelAlias.name })
      .from(channelDevicesAlias)
      .innerJoin(channelAlias, and(eq(channelDevicesAlias.channel_id, channelAlias.id), eq(channelAlias.app_id, app_id)))
      .where(and(eq(channelDevicesAlias.device_id, device_id), eq(channelDevicesAlias.app_id, app_id)))
      .limit(1)

    cloudlog({ requestId: c.get('requestId'), message: 'stats channel override Query:', channelQuery: channelQuery.toSQL() })
    const channel = await channelQuery.then(data => data.at(0))
    if (channel?.name)
      return channel
  }
  const getChannelByName = async (channelName: string | null) => {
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

    cloudlog({ requestId: c.get('requestId'), message: 'stats channel Query:', channelQuery: channelQuery.toSQL(), fallbackChannelName: channelName })
    const channel = await channelQuery.then(data => data.at(0))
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeManifest: boolean,
  includeMetadata = false,
) {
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
  cloudlog({ requestId: c.get('requestId'), message: 'channel self override Query:', channelSelfOverrideQuery: channel.toSQL() })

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
  cloudlog({ requestId: c.get('requestId'), message: 'channel Query:', channelQuery: channelQuery.toSQL() })
  const channel = channelQuery.then(data => data.at(0))

  return channel
}

export function requestManifestEntriesPostgres(
  c: Context,
  versionId: number,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
) {
  cloudlog({ requestId: c.get('requestId'), message: 'rollout manifest Query:', versionId })
  return drizzleClient.execute<VersionManifestRow>(versionManifestRowsSql(sql`${versionId}::bigint`))
    .then(result => completeVersionManifest(result.rows))
}

export function requestInfosChannelByIdPostgresRollout(
  c: Context,
  app_id: string,
  channelId: number,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeMetadata = false,
) {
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

  cloudlog({ requestId: c.get('requestId'), message: 'channel self override rollout Query:', channelSelfOverrideQuery: channel.toSQL() })
  return channel.then(data => data.at(0))
}

export function requestInfosChannelDevicePostgresRollout(
  c: Context,
  app_id: string,
  device_id: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  includeMetadata = false,
) {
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

  cloudlog({ requestId: c.get('requestId'), message: 'channelDevice rollout Query:', channelDeviceQuery: channelDevice.toSQL() })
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

  cloudlog({ requestId: c.get('requestId'), message: 'channel rollout Query:', channelQuery: channelQuery.toSQL() })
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
    ? await requestManifestEntriesPostgres(c, selectedVersion.id, drizzleClient)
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
    drizzleClient,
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
      channelDevice = requestInfosChannelByIdPostgres(c, app_id, channelSelfOverrideChannelId, drizzleClient, shouldFetchManifest, includeMetadata)
    }
    else if (shouldQueryChannelOverride) {
      channelDevice = requestInfosChannelDevicePostgres(c, app_id, device_id, drizzleClient, shouldFetchManifest, includeMetadata)
    }
    else {
      cloudlog({ requestId: c.get('requestId'), message: 'Skipping channel device override query' })
      channelDevice = Promise.resolve(null)
    }
    const channel = requestInfosChannelPostgres(c, platform, app_id, defaultChannel, drizzleClient, shouldFetchManifest, includeMetadata)

    return Promise.all([channelDevice, channel])
      .then(([channelOverride, channelData]) => ({ channelData, channelOverride }))
      .catch((e) => {
        logPgError(c, 'requestInfosPostgres', e)
        throw e
      })
  }

  let channelDevice: ReturnType<typeof requestInfosChannelByIdPostgresRollout> | ReturnType<typeof requestInfosChannelDevicePostgresRollout> | Promise<null>
  if (typeof channelSelfOverrideChannelId === 'number') {
    channelDevice = requestInfosChannelByIdPostgresRollout(c, app_id, channelSelfOverrideChannelId, drizzleClient, includeMetadata)
  }
  else if (shouldQueryChannelOverride) {
    channelDevice = requestInfosChannelDevicePostgresRollout(c, app_id, device_id, drizzleClient, includeMetadata)
  }
  else {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping channel device override rollout query' })
    channelDevice = Promise.resolve(null)
  }
  const channel = requestInfosChannelPostgresRollout(c, platform, app_id, defaultChannel, drizzleClient, includeMetadata)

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
}

export async function getAppOwnerPostgres(
  c: Context,
  appId: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  actions: PlanAction[] = [],
): Promise<AppOwnerPostgresResult | null> {
  try {
    if (actions.length === 0)
      return null
    const orgAlias = alias(schema.orgs, 'orgs')
    const planExpression = buildPlanValidationExpression(actions, schema.apps.owner_org)

    const appOwner = await drizzleClient
      .select({
        owner_org: schema.apps.owner_org,
        plan_valid: planExpression,
        channel_device_count: schema.apps.channel_device_count,
        manifest_bundle_count: schema.apps.manifest_bundle_count,
        rollout_channel_count: schema.apps.rollout_channel_count,
        rollout_paused_version_names: schema.apps.rollout_paused_version_names,
        expose_metadata: schema.apps.expose_metadata,
        allow_device_custom_id: schema.apps.allow_device_custom_id,
        block_provider_infra_requests: schema.apps.block_provider_infra_requests,
        device_data_collection: schema.apps.device_data_collection,
        orgs: {
          created_by: orgAlias.created_by,
          id: orgAlias.id,
          management_email: orgAlias.management_email,
        },
      })
      .from(schema.apps)
      .where(eq(schema.apps.app_id, appId))
      .leftJoin(orgAlias, eq(schema.apps.owner_org, orgAlias.id))
      .limit(1)
      .then(data => data[0])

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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<AppBlockProviderInfraRequestsLookup> {
  try {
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
    return { status: 'error' }
  }
}

export async function getAppVersionPostgres(
  c: Context,
  appId: string,
  versionName: string,
  allowedDeleted: boolean | undefined,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ id: number, owner_org: string } | null> {
  try {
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
    return appVersion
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
    return []
  }
}

export async function getChannelDeviceOverridePg(
  c: Context,
  appId: string,
  deviceId: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ app_id: string, device_id: string, channel_id: { id: number, allow_device_self_set: boolean, name: string } } | null> {
  try {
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
    return null
  }
}

async function getChannelByPg(
  c: Context,
  appId: string,
  channelFilter: SQL,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  logName: string,
): Promise<ChannelLookupResult | null> {
  try {
    return await drizzleClient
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
  return getChannelByPg(c, appId, eq(schema.channels.name, channelName), drizzleClient, 'getChannelByNamePg')
}

export async function getChannelByIdPg(
  c: Context,
  appId: string,
  channelId: number,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<ChannelLookupResult | null> {
  return getChannelByPg(c, appId, eq(schema.channels.id, channelId), drizzleClient, 'getChannelByIdPg')
}

export async function getMainChannelsPg(
  c: Context,
  appId: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ name: string, ios: boolean, android: boolean, electron: boolean }[]> {
  try {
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
    return []
  }
}

export async function getCompatibleChannelsPg(
  c: Context,
  appId: string,
  platform: 'ios' | 'android' | 'electron',
  isEmulator: boolean,
  isProd: boolean,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<{ id: number, name: string, allow_device_self_set: boolean, allow_emulator: boolean, allow_device: boolean, allow_dev: boolean, allow_prod: boolean, ios: boolean, android: boolean, electron: boolean, public: boolean }[]> {
  try {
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
  catch (e: unknown) {
    logPgError(c, 'getCompatibleChannelsPg', e)
    return []
  }
}
