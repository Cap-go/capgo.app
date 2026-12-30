import { isRestrictedServingPolicy, parseServingPolicy, servingPolicyKey } from '../plugin_runtime/utils/servingRegions.ts'
import { servingRegionReaderEpoch } from '../plugin_runtime/utils/servingRegionRollout.js'
import { parseServingPolicyDocument } from '../plugin_runtime/utils/servingPolicy.ts'
// Writes the KV plugin state (plugin_runtime/utils/pluginState.ts) from the
// EU read replica. Primary statement-level triggers queue what changed in
// public.plugin_state_sync_pending (migration plugin_kv_state); each wake
// drains the queue in its own short transactions:
//   claim_plugin_state_sync() -> rebuild the KV keys -> ack_plugin_state_sync()
// The acknowledgement durably queues the edge purge before deleting sync
// work, so the Cache API copies of the
// old documents leave every data center. Snapshot purges use an isolated tag
// and do not repeat the replica-lag ladder or evict the database cohort.
//
// Per app, in order: bundle-name keys, device override keys and manifests
// first, the app document last. The app document is the completion marker the
// plugin reads: a first (full) sync writes every key of the app before it, and
// resumes from a cursor when one wake cannot finish a large app.
//
// Runs in the Cloudflare API worker (PLUGIN_STATE binding). A runtime without
// the binding (Supabase functions) forwards the wake to CLOUDFLARE_FUNCTION_URL.

import type { KVNamespace, KVNamespacePutOptions, R2Bucket, R2Conditional, R2ListOptions } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { PluginStateAppDoc, PluginStateChannelRow, PluginStateDeviceDoc, PluginStateManifestDoc, PluginStateManifestFallbackDoc, PluginStatePlan, PluginStateStripe, PluginStateVersionDoc } from '../plugin_runtime/utils/pluginStateFormat.ts'
import type { ServingPolicy } from '../plugin_runtime/utils/servingRegions.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import {
  PLUGIN_STATE_FORMAT,
  PLUGIN_STATE_INLINE_OVERRIDES_LIMIT,
  isPluginStateGeneration,
  pluginStateAppKey,
  pluginStateDeviceKey,
  pluginStateDeviceKeyPrefix,
  pluginStateImmutableKey,
  pluginStateManifestKey,
  pluginStateVersionKey,
  pluginStateVersionKeyPrefix,
} from '../plugin_runtime/utils/pluginStateFormat.ts'
import { parsePluginStateApp, parsePluginStatePointer } from '../plugin_runtime/utils/pluginStateValidation.ts'
import { selectPluginStateChannelListIds, selectPluginStateChannels, selectPluginStateOwner } from '../plugin_runtime/utils/pluginStateSelects.ts'
import { pluginStateAppCacheTag, pluginStateSnippetAppCacheTag } from '../plugin_runtime/utils/updatesCacheTag.ts'
import { BRES, middlewareAPISecret, parseBody } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { backgroundTask, getEnv } from '../utils/utils.ts'
import {
  ackPluginStateGc,
  ackPluginStateSyncProgress,
  ackServingPolicySync,
  checkPluginStateAppExists,
  checkReplicaCommitMarkerLocal,
  checkReplicaCommitMarkerSubscription,
  claimPluginStateGc,
  claimPluginStateSync,
  claimServingPolicySyncSource,
  commitPluginStateInventory,
  deferServingPolicySync,
  enqueuePluginStateFullSync,
  getPluginStateManifestVersion,
  getPluginStateServingRegions,
  listPluginStateDevicePage,
  listPluginStateInventoryApps,
  listPluginStateKnownDevices,
  listPluginStateKnownVersions,
  listPluginStateMatchingDevices,
  listPluginStateMatchingVersions,
  listPluginStateVersionPage,
  pluginStateSyncEnabled,
  preparePluginStateInventory,
  readPluginStateInlineOverrides,
  readPluginStateManifestRows,
  readPluginStateOrgPlan,
  readPluginStateStripeInfo,
  readPluginStateSyncStatuses,
} from './queries.generated.ts'
import { purgeUpdatesCacheTags } from './updates_cache_purge.ts'

/** Stay inside the 30s waitUntil budget; the cron tick picks up the rest. */
const DRAIN_BUDGET_MS = 20_000
/** A full sync past this resumes on the next claim (cursor in the queue row). */
const APP_BUDGET_MS = 8_000
const CLAIM_LIMIT = 4
const APP_CONCURRENCY = 4
const KV_CONCURRENCY = 32
/** Small batches limit cursor replay; a separate invocation-wide gate bounds manifest memory. */
const MANIFEST_CONCURRENCY = 2
const PAGE_SIZE = 48
/** All KV and R2 operations share this cap, leaving room below the 1,000-operation limit. */
const PROVIDER_OPERATION_BUDGET = 800
/** R2 list() accepts up to 1,000 keys per page; active apps retain most keys so 1,000-key
 * cleanup pages minimize R2 list and EU-replica PG round trips. */
const KV_LIST_LIMIT = 1000
/** Cap deleted-app cleanup pages so tombstones stay strictly within PROVIDER_OPERATION_BUDGET. */
const CLEANUP_DELETE_LIST_LIMIT = 500
/** After advancing at least one deleted-app cleanup page, yield instead of issuing tiny tail pages. */
const CLEANUP_MIN_FOLLOWUP_LIST_LIMIT = 16
/** Minimum fair-share cleanup reservation (1 list + 2 ops/key for CLEANUP_MIN_FOLLOWUP_LIST_LIMIT keys). */
const CLEANUP_MIN_RESERVATION = 1 + 2 * CLEANUP_MIN_FOLLOWUP_LIST_LIMIT
/** Extra R2 operations reserved (when available) on existing-app cleanup pages so
 * a write ETag conflict retries cleanly instead of exhausting the page reservation. */
const CLEANUP_CONFLICT_MARGIN = 6
const KV_MAX_VALUE_BYTES = 25 * 1024 * 1024
/** Reserve headroom for rows, JS strings, document arrays, JSON encoding and Worker code. */
const MANIFEST_MEMORY_LIMIT_BYTES = 4 * 1024 * 1024
const MAX_PUBLICATION_ATTEMPTS = 5
/** Initial pointer GET, immutable KV PUT, then up to five CAS/GET pairs. */
const APP_SNAPSHOT_PUBLICATION_OPERATIONS = 2 + 2 * MAX_PUBLICATION_ATTEMPTS
/** Bound policy work so payload publication retains its own capacity. */
const POLICY_OPERATION_BUDGET = Math.floor(PROVIDER_OPERATION_BUDGET / 2)
/** Readiness GET plus every GET/CAS pair in one policy publication. */
const POLICY_PUBLICATION_OPERATIONS = 1 + 2 * MAX_PUBLICATION_ATTEMPTS
const IMMUTABLE_GC_AGE_MS = 24 * 60 * 60 * 1000
const IMMUTABLE_KEY_PREFIX = 'ps1:i:'
const MAX_BUSY_RETRIES = 40
const FORWARD_TIMEOUT_MS = 25_000
const FORWARDED_HEADER = 'x-capgo-plugin-state-forwarded'

type Db = ReturnType<typeof getPgExecutor>
type Pg = Awaited<ReturnType<typeof getPgClient>>
type SyncContext = Context<MiddlewareKeyVariables>

// These RPCs acquire leases or commit queue progress. A bare SELECT can be
// cached by Hyperdrive even though its custom function mutates the database.
// Commit each mutation before doing any KV/R2 work; keep shared read caching.
function mutate<T>(pg: Pg, run: (db: Db) => Promise<T>): Promise<T> {
  return withPgTransaction(pg, client => run(getPgExecutor(client, { logger: false })))
}

interface ClaimedApp {
  app_id: string
  jobs: { kind: 'app' | 'full' | 'device' | 'version' | 'manifest', ref: string }[]
  attempts: number
  required_commit_at: string
}

interface ClaimedServingPolicy {
  token: string
  generation: string
  app_id: string
  active_epoch: string | null
  required_commit_at: string
  /** This claim's attempt (absent from claims before 20261130042531). */
  attempts?: number
  /** A repaired or re-created job of an archived failure that may have written without purging. */
  purge_required?: boolean
}

interface SyncStatus {
  fully_synced: boolean
  pending_full: boolean
  archived_full: boolean
}

interface ClaimResult {
  status: 'busy' | 'empty' | 'ok'
  lease_token?: string
  generation?: string
  apps?: ClaimedApp[]
  has_more?: boolean
  retry_after_ms?: number
}

type CompletedKey = ClaimedApp['jobs'][number] & { kind: 'version' | 'manifest' }

interface AppOutcome {
  appId: string
  ok: boolean
  appPublished?: boolean
  /** A full sync finished (the app document is complete). */
  fullDone?: boolean
  /** The app no longer exists (tombstone written). */
  removed?: boolean
  /** Unfinished full sync: requeue with this cursor. */
  continuation?: string
  /** Bundle-name keys changed (purge the versions tag). */
  versionsChanged?: boolean
  changed?: boolean
  error?: unknown
  /** Independently published keys that can settle even if later work stops. */
  completed?: CompletedKey[]
  /** No provider failure: release unfinished work when this invocation is full. */
  deferred?: boolean
}

export function getPluginStateStore(c: SyncContext): KVNamespace | null {
  return (c.env as { PLUGIN_STATE?: KVNamespace } | undefined)?.PLUGIN_STATE ?? null
}

export function getPluginStatePointers(c: SyncContext): R2Bucket | null {
  return (c.env as { PLUGIN_STATE_POINTERS?: R2Bucket } | undefined)?.PLUGIN_STATE_POINTERS ?? null
}

async function runLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  })
  const settled = await Promise.allSettled(workers)
  const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
  if (failures.length > 1)
    throw new AggregateError(failures, 'plugin state concurrent work failed', { cause: failures.find(error => !isDeferredWork(error)) ?? failures[0] })
  if (failures.length === 1)
    throw failures[0]
  return results
}

class KvBudgetExhausted extends Error {}
class PluginStateSourceUnavailable extends Error {}
class PluginStateSourceDeadlineExceeded extends PluginStateSourceUnavailable {}

function workFailureLeaves(error: unknown): unknown[] {
  return error instanceof AggregateError ? error.errors.flatMap((cause: unknown) => workFailureLeaves(cause)) : [error]
}

function everyWorkFailure(error: unknown, predicate: (cause: unknown) => boolean) {
  const failures = workFailureLeaves(error)
  return failures.length > 0 && failures.every(predicate)
}

function isCapacityStop(error: unknown) {
  return everyWorkFailure(error, cause => cause instanceof KvBudgetExhausted)
}

function isSourceDeferral(error: unknown) {
  return everyWorkFailure(error, cause => cause instanceof PluginStateSourceUnavailable)
}

function isDeferredWork(error: unknown) {
  return everyWorkFailure(error, cause => cause instanceof PluginStateSourceUnavailable || cause instanceof KvBudgetExhausted)
}

export function createPluginStateWorkLimiter(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async function run<T>(work: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      if (active < limit) {
        active++
        resolve()
      }
      else {
        waiting.push(resolve)
      }
    })
    try {
      return await work()
    }
    finally {
      const next = waiting.shift()
      if (next)
        next()
      else
        active--
    }
  }
}

export function createPluginStateSourceWork() {
  return { reads: createPluginStateWorkLimiter(APP_CONCURRENCY), manifest: createPluginStateWorkLimiter(1) }
}

/** Each document/page checks the primary claim's commit barrier inside the
 * same repeatable-read snapshot as all of its source data. Marker age or a
 * transport heartbeat alone cannot prove that an enqueue has replicated.
 * Claims reserve a monotonic value in the replicated marker after observing
 * committed producer rows. Its visibility proves those earlier commits have
 * applied too, even across primary clock rollback. Retain PostgreSQL's
 * timestamp precision, never round in JS.
 * Transactions end before provider I/O. Request-path caching is unchanged. */
export function createPluginStateSourceReader(c: SyncContext, deadline: number, requiredCommitAt: string, work = createPluginStateSourceWork()) {
  return {
    async read<T>(run: (db: Db) => Promise<T>): Promise<T> {
      return work.reads(async () => {
        if (Date.now() >= deadline)
          throw new PluginStateSourceDeadlineExceeded('plugin state snapshot deadline exhausted before source I/O')
        let pg: Pg | null = null
        try {
          if (!requiredCommitAt)
            throw new Error('plugin state claim has no source commit barrier')
          pg = await getPgClient(c, 'eu-replica')
          return await withPgTransaction(pg, async (client) => {
            const db = getPgExecutor(client, { logger: false })
            // On a logical subscriber a heartbeat can stream before source tables
            // finish their initial copy, so all inputs must stream in its
            // subscription. A physical standby replays WAL in order and needs
            // only the marker. Local/CI uses an explicitly configured fixture.
            const localFixture = getEnv(c, 'ENV_NAME').endsWith('-local') && Boolean(getEnv(c, 'LOCAL_READ_REPLICA_SUPABASE_DB_URL'))
            const marker = localFixture
              ? await checkReplicaCommitMarkerLocal.run(db, { requiredCommitAt })
              : await checkReplicaCommitMarkerSubscription.run(db, { requiredCommitAt })
            if (marker?.ready !== true)
              throw new Error('EU source commit marker has not reached the claimed change')
            return run(db)
          }, { appendSql: 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY' })
        }
        catch (cause) {
          throw new PluginStateSourceUnavailable('EU plugin state source unavailable', { cause })
        }
        finally {
          if (pg)
            closeClient(c, pg)
        }
      })
    },
    manifest: work.manifest,
  }
}

type SourceReader = ReturnType<typeof createPluginStateSourceReader>

interface PublicationBudget { remaining: number }
interface KvStore {
  get: (key: string, options: { type: 'json' }) => Promise<unknown>
  put: (key: string, value: string, options?: KVNamespacePutOptions) => Promise<void>
  delete: (key: string) => Promise<void>
  list: (options: { prefix: string, cursor?: string, limit: number }) => Promise<{
    keys: { name: string, metadata?: unknown }[]
    list_complete: boolean
    cursor?: string
  }>
}
interface PointerStore {
  get: (key: string) => Promise<{ etag: string, json: () => Promise<unknown>, customMetadata?: Record<string, string> } | null>
  put: (key: string, value: string, options: { onlyIf: R2Conditional, httpMetadata: { contentType: string }, customMetadata?: Record<string, string> }) => Promise<unknown | null>
  list: (options: R2ListOptions) => Promise<{ objects: { key: string, etag?: string, customMetadata?: Record<string, string> }[], truncated: boolean, cursor?: string }>
}

interface PublicationPrecondition { generation: string, etag: string, digest?: string }
interface ListedPointer { name: string, etag?: string, generation?: string, digest?: string }

/** Ignore the snapshot timestamp, while retaining every response-affecting field. */
async function publicationDigest(value: unknown) {
  const content = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'built_at'))
    : value
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(content)))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function pointerDigest(value: string | undefined) {
  return value && /^[0-9a-f]{64}$/.test(value) ? value : undefined
}

function reserveProviderOperation(budget: PublicationBudget) {
  if (budget.remaining <= 0)
    throw new KvBudgetExhausted('plugin state provider operation budget exhausted')
  budget.remaining--
}

async function validateServingPolicyActivation(pointers: PointerStore, policy: ServingPolicy, activeEpoch: string | null, budget: PublicationBudget) {
  if (activeEpoch && activeEpoch !== servingRegionReaderEpoch)
    throw new Error('Serving policy activation requires ready readers')
  if (!isRestrictedServingPolicy(policy))
    return
  if (!activeEpoch || activeEpoch !== servingRegionReaderEpoch)
    throw new Error('Serving policy activation requires ready readers')
  reserveProviderOperation(budget)
  const readiness = await pointers.get('sr1:ready')
  const ready: unknown = readiness ? await readiness.json() : null
  if (!ready || typeof ready !== 'object' || !('f' in ready) || ready.f !== 1 || !('epoch' in ready) || ready.epoch !== activeEpoch)
    throw new Error('Serving policy activation requires all ingress gates to be ready')
}

/** Readers treat a missing document as the legacy all-regions/Route default. */
function sameServingPolicy(left: ServingPolicy, right: ServingPolicy) {
  return left.mode === right.mode && left.regions.length === right.regions.length
    && left.regions.every(region => right.regions.includes(region))
}

/**
 * Strong policy CAS is independent of the KV payload writer and its bindings.
 * Resolves true when the policy readers enforce changed, so the caller
 * purges the cached copies (ack_serving_policy_sync p_changed).
 */
export function createServingPolicyPublisher(pointers: PointerStore, generation: string, budget: PublicationBudget) {
  const reserve = () => reserveProviderOperation(budget)
  return async (appId: string, regions: unknown, mode: unknown, activeEpoch: string | null = null): Promise<boolean> => {
    const policy = parseServingPolicy(regions, mode)
    await validateServingPolicyActivation(pointers, policy, activeEpoch, budget)
    const key = servingPolicyKey(appId)
    for (let attempt = 0; attempt < MAX_PUBLICATION_ATTEMPTS; attempt++) {
      reserve()
      const previous = await pointers.get(key)
      let enforced = parseServingPolicy(undefined, undefined)
      if (previous) {
        const current = parseServingPolicyDocument(await previous.json(), appId)
        // Our own generation is already stored: an earlier attempt of this job
        // wrote it but may not have committed its ACK, so whether it changed
        // the policy is unknown. Purge conservatively; it is one rare purge.
        if (BigInt(current.generation) === BigInt(generation))
          return true
        // A newer generation owns the purge of its own change.
        if (BigInt(current.generation) > BigInt(generation))
          return false
        if (!activeEpoch && isRestrictedServingPolicy(current.policy))
          throw new Error('Preparation cannot replace an active restrictive policy')
        enforced = current.policy
      }
      reserve()
      const written = await pointers.put(key, JSON.stringify({ f: 1, app_id: appId, generation, policy }), {
        onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'application/json' },
      })
      if (written)
        return !sameServingPolicy(enforced, policy)
    }
    throw new Error('Serving policy publication contention exceeded 5 attempts')
  }
}

/** Immutable KV values plus an R2 compare-and-set pointer fence late writers.
 * A lease check alone cannot protect KV after an awaited operation or a lost
 * DB connection. No old generation can replace a newer R2 pointer, even if
 * the old Worker resumes after its lease expired. */
export function createPluginStateSyncStore(namespace: KvStore, pointers: PointerStore, generation: string, budget: PublicationBudget = { remaining: PROVIDER_OPERATION_BUDGET }) {
  const written = new Set<string>()
  const published = new Set<string>()
  const reservedAppBudgets = new Map<string, PublicationBudget>()
  let changed = false
  const reserve = () => reserveProviderOperation(budget)
  async function readPointer(key: string, operationBudget = budget) {
    reserveProviderOperation(operationBudget)
    const object = await pointers.get(key)
    return object ? { value: parsePluginStatePointer(await object.json()), etag: object.etag, digest: pointerDigest(object.customMetadata?.digest) } : null
  }
  async function readPrecondition(key: string, operationBudget = budget): Promise<PublicationPrecondition | null> {
    const pointer = await readPointer(key, operationBudget)
    return pointer ? { generation: pointer.value.generation, etag: pointer.etag, digest: pointer.digest } : null
  }
  async function publish(key: string, value: unknown, deleted: boolean, listed?: PublicationPrecondition, operationBudget = budget) {
    if (written.has(key))
      return
    const publicationBudget = reservedAppBudgets.get(key) ?? operationBudget
    let previous = listed ?? await readPrecondition(key, publicationBudget)
    if (previous && BigInt(previous.generation) >= BigInt(generation)) {
      written.add(key)
      return
    }
    const digest = await publicationDigest(deleted ? null : value)
    const kvKey = deleted ? null : await pluginStateImmutableKey(key, generation)
    if (kvKey !== null) {
      reserveProviderOperation(publicationBudget)
      await namespace.put(kvKey, JSON.stringify(value), {
        metadata: { logical_key: key, generation, written_at: Date.now() },
      })
    }
    for (let attempt = 0; attempt < MAX_PUBLICATION_ATTEMPTS; attempt++) {
      reserveProviderOperation(publicationBudget)
      const object = await pointers.put(key, JSON.stringify({ f: 1, generation, kvKey }), {
        onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'application/json' },
        // R2 writes this metadata atomically with the pointer body. Cleanup
        // can use a strong listing's generation and ETag as its first CAS
        // precondition, without a separate GET for every historical key.
        customMetadata: { generation, digest },
      })
      if (object) {
        changed ||= previous?.digest !== digest
        written.add(key)
        published.add(key)
        return
      }
      previous = await readPrecondition(key, publicationBudget)
      if (previous && BigInt(previous.generation) >= BigInt(generation)) {
        written.add(key)
        return
      }
    }
    throw new Error('plugin state pointer compare-and-set contention exceeded 5 attempts')
  }
  async function listPointers(options: { prefix: string, cursor?: string, limit: number }, operationBudget = budget) {
    reserveProviderOperation(operationBudget)
    const listed = await pointers.list({ ...options, include: ['customMetadata'] })
    if (listed.truncated && !listed.cursor)
      throw new Error('plugin state pointer listing has no continuation cursor')
    return {
      keys: listed.objects.map((object): ListedPointer => ({
        name: object.key,
        etag: object.etag,
        generation: isPluginStateGeneration(object.customMetadata?.generation) ? object.customMetadata.generation : undefined,
        digest: pointerDigest(object.customMetadata?.digest),
      })),
      list_complete: !listed.truncated,
      cursor: listed.cursor ?? '',
    }
  }
  function deleteListedPointer(pointer: ListedPointer, operationBudget = budget) {
    // Refresh tombstones too: an expired older publisher may still resume.
    // A matching null digest suppresses purges, not the generation fence.
    const known = pointer.etag && isPluginStateGeneration(pointer.generation)
      ? { etag: pointer.etag, generation: pointer.generation, digest: pointer.digest }
      : undefined
    return publish(pointer.name, null, true, known, operationBudget)
  }
  return {
    get remaining() { return budget.remaining },
    get changed() { return changed },
    hasPublished: (key: string) => published.has(key),
    /** Atomically carve `operations` out of the shared provider budget for a
     * bounded step (such as one cleanup page). Calls on the returned handle
     * draw from that reservation instead of competing with concurrent apps;
     * `release()` refunds any unused slots back to the shared budget. */
    reserveOperations(operations: number) {
      if (!Number.isInteger(operations) || operations <= 0 || budget.remaining < operations)
        return null
      const reserved: PublicationBudget = { remaining: operations }
      budget.remaining -= operations
      let released = false
      const release = () => {
        if (released)
          return
        released = true
        budget.remaining += reserved.remaining
        reserved.remaining = 0
      }
      return {
        get remaining() { return reserved.remaining },
        list: (options: { prefix: string, cursor?: string, limit: number }) => listPointers(options, reserved),
        deleteListed: (pointer: ListedPointer) => deleteListedPointer(pointer, reserved),
        release,
      }
    },
    reserveAppPublication(key: string) {
      if (reservedAppBudgets.has(key))
        throw new Error('app publication is already reserved')
      if (budget.remaining < APP_SNAPSHOT_PUBLICATION_OPERATIONS)
        throw new KvBudgetExhausted('app publication capacity unavailable')
      const appBudget = { remaining: APP_SNAPSHOT_PUBLICATION_OPERATIONS }
      budget.remaining -= appBudget.remaining
      reservedAppBudgets.set(key, appBudget)
      let released = false
      return () => {
        if (released)
          return
        released = true
        reservedAppBudgets.delete(key)
        budget.remaining += appBudget.remaining
        appBudget.remaining = 0
      }
    },
    publishServingPolicy: createServingPolicyPublisher(pointers, generation, budget),
    async getApp(key: string) {
      const pointer = await readPointer(key)
      if (!pointer?.value.kvKey)
        return null
      reserve()
      const value = await namespace.get(pointer.value.kvKey, { type: 'json' })
      if (value === null)
        return null
      try {
        return parsePluginStateApp(value)
      }
      catch {
        // A corrupt previous document must not prevent the repair writer
        // from replacing it with a fresh EU-replica snapshot.
        return null
      }
    },
    list: (options: { prefix: string, cursor?: string, limit: number }) => listPointers(options),
    delete: (key: string) => publish(key, null, true),
    deleteListed: (pointer: ListedPointer) => deleteListedPointer(pointer),
    putJson: (key: string, value: unknown) => publish(key, value, false),
  }
}

type SyncStore = ReturnType<typeof createPluginStateSyncStore>

function putJson(store: SyncStore, key: string, value: unknown) {
  return store.putJson(key, value)
}

// ---- Documents ------------------------------------------------------------

/** Plan inputs of buildPlanValidationExpression for the app owner. */
async function readPlan(db: Db, ownerOrg: string): Promise<PluginStatePlan> {
  const org = await readPluginStateOrgPlan.run(db, { ownerOrg })
  const customerId = org?.customer_id ?? null
  let stripe: PluginStateStripe | null = null
  if (customerId !== null) {
    const row = await readPluginStateStripeInfo.run(db, { customerId })
    stripe = row ?? null
  }
  return { has_credits: org?.has_credits === true, customer_id: customerId, stripe }
}

async function readInlineOverrides(db: Db, appId: string): Promise<Record<string, number> | null> {
  const overrides = await readPluginStateInlineOverrides.run(db, {
    appId,
    limit: PLUGIN_STATE_INLINE_OVERRIDES_LIMIT + 1,
  })
  if (overrides.length > PLUGIN_STATE_INLINE_OVERRIDES_LIMIT)
    return null
  // Null prototype: a "__proto__" device id must stay an own key.
  const map = Object.create(null) as Record<string, number>
  for (const override of overrides)
    map[override.device_id] = Number(override.channel_id)
  return map
}

/** Bundles the app's channels serve (main and rollout), the ones /updates loads manifests for. */
function servedVersionIds(channels: PluginStateChannelRow[]) {
  const ids = new Set<number>()
  for (const row of channels) {
    for (const version of [row.version, row.rolloutVersion]) {
      if (version?.id !== null && version?.id !== undefined)
        ids.add(Number(version.id))
    }
  }
  return [...ids]
}

function manifestFallback(version: { id: string | number | bigint, app_id: string }, reason: PluginStateManifestFallbackDoc['reason'] = 'kv_value_limit'): PluginStateManifestFallbackDoc {
  return {
    f: PLUGIN_STATE_FORMAT,
    built_at: Date.now(),
    app_id: version.app_id,
    version_id: Number(version.id),
    fallback: 'replica',
    reason,
  }
}

async function buildManifestDocSnapshot(db: Db, versionId: number): Promise<PluginStateManifestDoc | PluginStateManifestFallbackDoc | null> {
  const version = await getPluginStateManifestVersion.run(db, { versionId })
  if (!version)
    return null
  if (version.has_version_files === false) {
    return {
      f: PLUGIN_STATE_FORMAT,
      built_at: Date.now(),
      version_id: Number(version.id),
      app_id: version.app_id,
      deleted: version.deleted,
      entries: [],
      sizes: [],
    }
  }
  // Aggregate the conservative byte estimate and fetch rows in a single query
  // so Postgres only joins version_files -> delta_files once. When the
  // estimate exceeds the Worker or KV cap, the LEFT JOIN condition returns
  // only the header row with NULL manifest columns so oversize rows never
  // transfer over the wire or buffer in Worker memory.
  const limitBytes = Math.min(KV_MAX_VALUE_BYTES, MANIFEST_MEMORY_LIMIT_BYTES)
  const manifestRows = await readPluginStateManifestRows.run(db, { versionId, limitBytes })
  const estimatedBytes = Number(manifestRows[0]?.estimated_bytes ?? 0)
  if (estimatedBytes > KV_MAX_VALUE_BYTES)
    return manifestFallback(version)
  if (estimatedBytes > MANIFEST_MEMORY_LIMIT_BYTES)
    return manifestFallback(version, 'worker_memory_limit')
  const files = manifestRows.filter(
    (row): row is {
      estimated_bytes: bigint
      file_name: string
      file_hash: string
      s3_path: string
      file_size: bigint | null
      expected: number
    } => row.expected != null && row.file_name != null && row.file_hash != null && row.s3_path != null,
  )
  const complete = files.length > 0 && files.length === Number(files[0].expected)
  return {
    f: PLUGIN_STATE_FORMAT,
    built_at: Date.now(),
    version_id: Number(version.id),
    app_id: version.app_id,
    deleted: version.deleted,
    entries: complete ? files.map(file => ({ file_name: file.file_name, file_hash: file.file_hash, s3_path: file.s3_path })) : [],
    sizes: complete ? files.map(file => [file.file_hash, file.file_size == null ? null : String(file.file_size)] as [string, string | null]) : [],
  }
}

export function buildManifestDoc(source: SourceReader, versionId: number) {
  return source.read(db => buildManifestDocSnapshot(db, versionId))
}

/** The replica remains the source of truth for a valid manifest larger
 * than KV accepts. Publishing an explicit marker avoids poison retries and
 * replaces any previously cached smaller representation of this bundle. */
export function pluginStateManifestPublication(doc: PluginStateManifestDoc | PluginStateManifestFallbackDoc) {
  if ('fallback' in doc)
    return doc
  const serialized = JSON.stringify(doc)
  if (new TextEncoder().encode(serialized).byteLength <= KV_MAX_VALUE_BYTES)
    return doc
  return {
    f: PLUGIN_STATE_FORMAT,
    built_at: doc.built_at,
    app_id: doc.app_id,
    version_id: doc.version_id,
    fallback: 'replica',
    reason: 'kv_value_limit',
  }
}

async function syncManifests(source: SourceReader, store: SyncStore, versionIds: number[], completed?: (versionId: number) => void) {
  // Each producer transaction queues its own pending row, so one claim can
  // carry the same version many times (one per file size filled in). A
  // manifest is read once per drain; the ack settles every row by kind/ref.
  await runLimited([...new Set(versionIds)], MANIFEST_CONCURRENCY, versionId => source.manifest(async () => {
    const doc = await buildManifestDoc(source, versionId)
    if (doc)
      await putJson(store, pluginStateManifestKey(versionId), pluginStateManifestPublication(doc))
    else
      await store.delete(pluginStateManifestKey(versionId))
    if (store.hasPublished(pluginStateManifestKey(versionId)))
      completed?.(versionId)
  }))
}

async function buildAppDocSnapshot(db: Db, appId: string, previousManifestIds: number[] = []): Promise<{ doc: PluginStateAppDoc, newManifestIds: number[] }> {
  const owner = await selectPluginStateOwner(db, appId)
  if (!owner)
    return { doc: { f: PLUGIN_STATE_FORMAT, app_id: appId, built_at: Date.now(), exists: false }, newManifestIds: [] }
  const [plan, channels, overrides, channelListIds] = await Promise.all([
    readPlan(db, owner.owner_org),
    selectPluginStateChannels(db, appId),
    readInlineOverrides(db, appId),
    selectPluginStateChannelListIds(db, appId),
  ])
  const served = servedVersionIds(channels)
  const known = new Set(previousManifestIds)
  return {
    doc: {
      f: PLUGIN_STATE_FORMAT,
      app_id: appId,
      built_at: Date.now(),
      exists: true,
      owner: owner as PluginStateAppDoc['owner'],
      plan,
      channels,
      channel_list_ids: channelListIds,
      overrides,
      manifest_ids: served,
    },
    newManifestIds: served.filter(id => !known.has(id)),
  }
}

export function buildAppDoc(source: SourceReader, appId: string, previousManifestIds: number[] = []) {
  return source.read(db => buildAppDocSnapshot(db, appId, previousManifestIds))
}

/** A stable revision lets a multi-invocation manifest pass detect channel
 * changes before publishing an app document that references its results. */
async function manifestRevision(versionIds: number[]) {
  const canonical = [...new Set(versionIds)].sort((left, right) => left - right)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function pluginStateManifestPage(versionIds: number[], after: number | null, limit = PAGE_SIZE) {
  return [...new Set(versionIds)]
    .filter(id => after === null || id > after)
    .sort((left, right) => left - right)
    .slice(0, limit)
}

/** A manifest pass commits its cursor after each small batch. Both invocation
 * capacity and the wall-clock deadline can stop it without losing progress. */
export async function syncPluginStateManifestPage(options: {
  versionIds: number[]
  after: number | null
  deadline: number
  available: () => number
  write: (versionIds: number[]) => Promise<void>
}) {
  const page = pluginStateManifestPage(options.versionIds, options.after)
  let after = options.after
  let completed = 0
  for (let offset = 0; offset < page.length; offset += MANIFEST_CONCURRENCY) {
    const batch = page.slice(offset, offset + MANIFEST_CONCURRENCY)
    if (Date.now() >= options.deadline || options.available() < batch.length)
      return { after, done: false }
    try {
      await options.write(batch)
    }
    catch (error) {
      if (!isCapacityStop(error))
        throw error
      return { after, done: false }
    }
    after = batch.at(-1)!
    completed += batch.length
  }
  return { after, done: completed === page.length && page.length < PAGE_SIZE }
}

/** Writes the app document, after the manifests of the bundles it serves.
 * Large rebuilds become a paginated full-sync continuation before any of
 * their manifests are written, so they cannot replay the same prefix forever. */
async function writeAppDoc(source: SourceReader, store: SyncStore, appId: string) {
  const appKey = await pluginStateAppKey(appId)
  const previous = await store.getApp(appKey)
  const { doc, newManifestIds } = await buildAppDoc(source, appId, previous?.manifest_ids ?? [])
  if (newManifestIds.length > Math.min(MANIFEST_CONCURRENCY, Math.max(store.remaining - 1, 0)))
    return { doc, continuation: JSON.stringify({ p: 'manifests', after: null, revision: null }) }
  if (newManifestIds.length > 0)
    await syncManifests(source, store, newManifestIds)
  await putJson(store, appKey, doc)
  return { doc }
}

async function syncVersionNames(source: SourceReader, store: SyncStore, appId: string, names: string[], completed: (name: string) => void) {
  const unique = [...new Set(names)]
  const found = await source.read(db => listPluginStateMatchingVersions.run(db, { appId, names: unique }))
  const byName = new Map(found.map(row => [row.name, row]))
  await runLimited(unique, KV_CONCURRENCY, async (name) => {
    const key = await pluginStateVersionKey(appId, name)
    const row = byName.get(name)
    if (row)
      await putJson(store, key, { id: Number(row.id), owner_org: row.owner_org, deleted: row.deleted } satisfies PluginStateVersionDoc)
    else
      await store.delete(key)
    if (store.hasPublished(key))
      completed(name)
  })
}

async function syncDevices(source: SourceReader, store: SyncStore, appId: string, deviceIds: string[]) {
  const unique = [...new Set(deviceIds)]
  const found = await source.read(db => listPluginStateMatchingDevices.run(db, { appId, deviceIds: unique }))
  const byDevice = new Map(found.map(row => [row.device_id, row]))
  await runLimited(unique, KV_CONCURRENCY, async (deviceId) => {
    const key = await pluginStateDeviceKey(appId, deviceId)
    const row = byDevice.get(deviceId)
    if (row)
      await putJson(store, key, { channel_id: Number(row.channel_id) } satisfies PluginStateDeviceDoc)
    else
      await putJson(store, key, { channel_id: null } satisfies PluginStateDeviceDoc)
  })
}

// ---- Full sync --------------------------------------------------------------

const fullSyncCursorSchema = z.discriminatedUnion('p', [
  z.object({ p: z.literal('versions'), after: z.string().nullable() }),
  z.object({ p: z.literal('devices'), after: z.string().nullable() }),
  z.object({ p: z.literal('clean_versions'), cursor: z.string().nullable() }),
  z.object({ p: z.literal('clean_devices'), cursor: z.string().nullable() }),
  z.object({ p: z.literal('manifests'), after: z.number().int().nonnegative().nullable(), revision: z.string().nullable() }),
  z.object({ p: z.literal('final'), revision: z.string().optional() }),
])

type FullSyncCursor = z.infer<typeof fullSyncCursorSchema>

function parseCursor(ref: string): FullSyncCursor {
  if (ref) {
    try {
      const parsed = fullSyncCursorSchema.safeParse(JSON.parse(ref))
      if (parsed.success)
        return parsed.data
    }
    catch {
      // Unreadable cursor: start over.
    }
  }
  return { p: 'versions', after: null }
}

/** Keep each bounded listing entry with its decoded source identity. Hashed
 * long keys cannot be decoded and are left alone, as before. */
function listedReferences(keys: ListedPointer[], prefix: string) {
  return keys.flatMap((pointer) => {
    const rest = pointer.name.slice(prefix.length)
    if (!rest || rest.startsWith('#'))
      return []
    try {
      return [{ pointer, ref: decodeURIComponent(rest) }]
    }
    catch {
      return []
    }
  })
}

/** Conservative per-key R2 operation count for tombstoning a listed pointer:
 * 1 R2 PUT when customMetadata provides generation+ETag, else 1 GET + 1 PUT. */
function cleanupDeleteOpCost(pointer: ListedPointer) {
  return pointer.etag && isPluginStateGeneration(pointer.generation) ? 1 : 2
}

/** Choose a cleanup page size that stays strictly inside the remaining provider budget.
 * Existing apps (`exists === true`) retain most keys, so R2's 1,000-key page is safe
 * (with bounded sub-paging if a single page holds more orphans than `remaining`).
 * Deleted apps (`exists === false`) tombstone every listed key (up to 2 R2 ops/key for
 * legacy pointers without metadata, plus 1 op for `list()`), so cap dynamically. */
export function pluginStateCleanupListLimit(exists: boolean, remaining: number): number {
  if (exists)
    return remaining >= 1 ? KV_LIST_LIMIT : 0
  return Math.min(CLEANUP_DELETE_LIST_LIMIT, Math.max(0, Math.floor((remaining - 1) / 2)))
}

interface CleanPrefixPageOptions {
  exists: boolean
  phase: 'clean_versions' | 'clean_devices'
  nextPhase: FullSyncCursor
  cursor: string | null
  prefix: string
  store: SyncStore
  progressed: boolean
  pageBudgetLimit: () => number
  readKnown: (refs: string[]) => Promise<Set<string>>
}

async function cleanDeletedPrefixPage(options: CleanPrefixPageOptions): Promise<{ advanced: boolean, nextCursor: FullSyncCursor }> {
  const { phase, nextPhase, cursor, prefix, store, progressed, pageBudgetLimit } = options
  const available = Math.min(store.remaining, pageBudgetLimit())
  const limit = pluginStateCleanupListLimit(false, available)
  if (limit <= 0 || (progressed && limit < CLEANUP_MIN_FOLLOWUP_LIST_LIMIT))
    return { advanced: false, nextCursor: { p: phase, cursor } }

  // Atomically reserve worst-case ops (1 list + 2 ops/key for legacy pointers)
  // before awaiting R2 so concurrent apps cannot exhaust the shared budget mid-page.
  const reservation = store.reserveOperations(1 + 2 * limit)
  if (!reservation)
    return { advanced: false, nextCursor: { p: phase, cursor } }
  try {
    const listed = await reservation.list({ prefix, cursor: cursor ?? undefined, limit })
    const stale = listedReferences(listed.keys, prefix)
    await runLimited(stale, KV_CONCURRENCY, entry => reservation.deleteListed(entry.pointer))
    return {
      advanced: true,
      nextCursor: listed.list_complete ? nextPhase : { p: phase, cursor: listed.cursor },
    }
  }
  finally {
    reservation.release()
  }
}

async function cleanExistingPrefixPage(options: CleanPrefixPageOptions): Promise<{ advanced: boolean, nextCursor: FullSyncCursor }> {
  const { phase, nextPhase, cursor, prefix, store, progressed, pageBudgetLimit, readKnown } = options
  const initialAvailable = Math.min(store.remaining, pageBudgetLimit())
  if (progressed && initialAvailable < CLEANUP_MIN_RESERVATION)
    return { advanced: false, nextCursor: { p: phase, cursor } }
  const listLimit = pluginStateCleanupListLimit(true, initialAvailable)
  if (listLimit <= 0)
    return { advanced: false, nextCursor: { p: phase, cursor } }
  const listReservation = store.reserveOperations(1)
  if (!listReservation)
    return { advanced: false, nextCursor: { p: phase, cursor } }
  let listed: Awaited<ReturnType<SyncStore['list']>>
  try {
    listed = await listReservation.list({ prefix, cursor: cursor ?? undefined, limit: listLimit })
  }
  finally {
    listReservation.release()
  }

  const references = listedReferences(listed.keys, prefix)
  const refs = references.map(entry => entry.ref)
  const kept = refs.length > 0 ? await readKnown(refs) : new Set<string>()
  const stale = references.filter(entry => !kept.has(entry.ref))

  if (stale.length === 0) {
    return {
      advanced: true,
      nextCursor: listed.list_complete ? nextPhase : { p: phase, cursor: listed.cursor },
    }
  }

  // Reserve delete capacity synchronously from the shared budget (capped at a fair
  // share while multiple apps run concurrently) before issuing any tombstone writes.
  // Include a small conflict margin when available so ETag retries do not exhaust
  // the page reservation; unused slots are refunded in `finally`.
  const available = Math.min(store.remaining, pageBudgetLimit())
  const estimatedOps = stale.reduce((sum, entry) => sum + cleanupDeleteOpCost(entry.pointer), 0)
  if (estimatedOps <= available) {
    const deleteReservation = store.reserveOperations(Math.min(available, estimatedOps + CLEANUP_CONFLICT_MARGIN))
    if (!deleteReservation)
      return { advanced: false, nextCursor: { p: phase, cursor } }
    try {
      await runLimited(stale, KV_CONCURRENCY, entry => deleteReservation.deleteListed(entry.pointer))
      return {
        advanced: true,
        nextCursor: listed.list_complete ? nextPhase : { p: phase, cursor: listed.cursor },
      }
    }
    finally {
      deleteReservation.release()
    }
  }

  // A 1,000-key page on an existing app can hold more orphans than fit in this
  // app's share of PROVIDER_OPERATION_BUDGET. Re-list a budget-bounded prefix
  // from the same cursor so cleanup advances cleanly instead of hitting
  // KvBudgetExhausted and replaying forever.
  const staleCostByName = new Map(stale.map(entry => [entry.pointer.name, cleanupDeleteOpCost(entry.pointer)]))
  const selectSubpage = (deleteBudget: number) => {
    let prefixCount = 0
    let opsNeeded = 0
    for (const key of listed.keys) {
      const cost = staleCostByName.get(key.name) ?? 0
      if (opsNeeded + cost > deleteBudget)
        break
      opsNeeded += cost
      prefixCount++
    }
    return { prefixCount, opsNeeded }
  }
  // Leave room for CLEANUP_CONFLICT_MARGIN when available so a write ETag
  // conflict retries inside the subpage reservation instead of replaying it;
  // fall back to full `available - 1` if budget is too tight for any key with margin.
  let subpage = selectSubpage(Math.max(0, available - 1 - CLEANUP_CONFLICT_MARGIN))
  if (subpage.prefixCount === 0)
    subpage = selectSubpage(Math.max(0, available - 1))
  if (subpage.prefixCount === 0)
    return { advanced: false, nextCursor: { p: phase, cursor } }

  const subpageReservation = store.reserveOperations(Math.min(available, 1 + subpage.opsNeeded + CLEANUP_CONFLICT_MARGIN))
  if (!subpageReservation)
    return { advanced: false, nextCursor: { p: phase, cursor } }
  try {
    const bounded = await subpageReservation.list({ prefix, cursor: cursor ?? undefined, limit: subpage.prefixCount })
    const checkedRefs = new Set(refs)
    const boundedStale = listedReferences(bounded.keys, prefix)
      .filter(entry => checkedRefs.has(entry.ref) && !kept.has(entry.ref))
    await runLimited(boundedStale, KV_CONCURRENCY, entry => subpageReservation.deleteListed(entry.pointer))
    return {
      advanced: true,
      nextCursor: bounded.list_complete ? nextPhase : { p: phase, cursor: bounded.cursor },
    }
  }
  finally {
    subpageReservation.release()
  }
}

async function cleanPrefixPage(options: CleanPrefixPageOptions): Promise<{ advanced: boolean, nextCursor: FullSyncCursor }> {
  return options.exists ? cleanExistingPrefixPage(options) : cleanDeletedPrefixPage(options)
}

/**
 * One step of an app's full sync: bundle names, device overrides, cleanup of
 * keys whose rows are gone, then the served manifests and the app document.
 * A missing app only gets the cleanup and a tombstone.
 */
async function fullSync(source: SourceReader, store: SyncStore, appId: string, ref: string, deadline: number, cleanupPageBudgetLimit: () => number): Promise<{ done: boolean, removed: boolean, cursor?: string }> {
  const exists = (await source.read(db => checkPluginStateAppExists.run(db, { appId }))) !== null
  let cursor = parseCursor(ref)
  if (!exists && (cursor.p === 'versions' || cursor.p === 'devices'))
    cursor = { p: 'clean_versions', cursor: null }

  let cleanupProgressed = false
  while (Date.now() < deadline) {
    try {
      switch (cursor.p) {
      case 'versions': {
        const after = cursor.after
        const page = await source.read(db => listPluginStateVersionPage.run(db, { appId, after, limit: PAGE_SIZE }))
        await runLimited(page, KV_CONCURRENCY, async row => putJson(store, await pluginStateVersionKey(appId, row.name), { id: Number(row.id), owner_org: row.owner_org, deleted: row.deleted } satisfies PluginStateVersionDoc))
        cursor = page.length < PAGE_SIZE ? { p: 'devices', after: null } : { p: 'versions', after: page.at(-1)!.name }
        break
      }
      case 'devices': {
        const after = cursor.after
        const page = await source.read(db => listPluginStateDevicePage.run(db, { appId, after, limit: PAGE_SIZE }))
        await runLimited(page, KV_CONCURRENCY, async row => putJson(store, await pluginStateDeviceKey(appId, row.device_id), { channel_id: Number(row.channel_id) } satisfies PluginStateDeviceDoc))
        cursor = page.length < PAGE_SIZE ? { p: 'clean_versions', cursor: null } : { p: 'devices', after: page.at(-1)!.device_id }
        break
      }
      case 'clean_versions': {
        const prefix = await pluginStateVersionKeyPrefix(appId)
        const step = await cleanPrefixPage({
          exists,
          phase: 'clean_versions',
          nextPhase: { p: 'clean_devices', cursor: null },
          cursor: cursor.cursor,
          prefix,
          store,
          progressed: cleanupProgressed,
          pageBudgetLimit: cleanupPageBudgetLimit,
          readKnown: async names => new Set((await source.read(db => listPluginStateKnownVersions.run(db, { appId, names }))).map(row => row.name)),
        })
        cursor = step.nextCursor
        if (!step.advanced)
          return { done: false, removed: false, cursor: JSON.stringify(cursor) }
        cleanupProgressed = true
        break
      }
      case 'clean_devices': {
        const prefix = await pluginStateDeviceKeyPrefix(appId)
        const step = await cleanPrefixPage({
          exists,
          phase: 'clean_devices',
          nextPhase: { p: 'manifests', after: null, revision: null },
          cursor: cursor.cursor,
          prefix,
          store,
          progressed: cleanupProgressed,
          pageBudgetLimit: cleanupPageBudgetLimit,
          readKnown: async deviceIds => new Set((await source.read(db => listPluginStateKnownDevices.run(db, { appId, deviceIds }))).map(row => row.device_id)),
        })
        cursor = step.nextCursor
        if (!step.advanced)
          return { done: false, removed: false, cursor: JSON.stringify(cursor) }
        cleanupProgressed = true
        break
      }
      case 'manifests': {
        const { doc } = await buildAppDoc(source, appId)
        const ids = doc.manifest_ids ?? []
        const revision = await manifestRevision(ids)
        const after = cursor.revision === revision ? cursor.after : null
        const progress = await syncPluginStateManifestPage({
          versionIds: ids,
          after,
          deadline,
          available: () => store.remaining,
          write: batch => syncManifests(source, store, batch),
        })
        cursor = progress.done
          ? { p: 'final', revision }
          : { p: 'manifests', after: progress.after, revision }
        if (!progress.done && progress.after === after)
          return { done: false, removed: false, cursor: JSON.stringify(cursor) }
        break
      }
      case 'final': {
        const { doc } = await buildAppDoc(source, appId)
        const revision = await manifestRevision(doc.manifest_ids ?? [])
        if (cursor.revision !== revision) {
          // Channel targets changed while this pass was running. Build their
          // artifacts before committing this newer app snapshot.
          cursor = { p: 'manifests', after: null, revision }
          break
        }
        await putJson(store, await pluginStateAppKey(appId), doc)
        return { done: true, removed: !doc.exists }
      }
      }
    }
    catch (error) {
      if (!isCapacityStop(error))
        throw error
      // The cursor only advances after a whole page succeeds. Replaying its
      // completed prefix is safe after the app cooldown.
      break
    }
  }
  return { done: false, removed: false, cursor: JSON.stringify(cursor) }
}

// ---- Drain --------------------------------------------------------------------

async function readSyncStatuses(pg: Pg, apps: ClaimedApp[]) {
  const appIds = apps.filter(item => !item.jobs.some(job => job.kind === 'full')
    && item.jobs.some(job => job.kind === 'app' || job.kind === 'device')).map(item => item.app_id)
  if (appIds.length === 0)
    return new Map<string, SyncStatus>()
  const statuses = await mutate(pg, db => readPluginStateSyncStatuses.run(db, { appIds }))
  return new Map(
    statuses
      .filter((status): status is SyncStatus & { app_id: string } => status.app_id !== null)
      .map(status => [status.app_id, status]),
  )
}

async function syncFullApp(source: SourceReader, store: SyncStore, item: ClaimedApp, fullJobs: ClaimedApp['jobs'], deadline: number, cleanupPageBudgetLimit: () => number): Promise<AppOutcome> {
  const appId = item.app_id
  // A fresh request restarts the full sync; otherwise resume the cursor.
  const ref = fullJobs.length === 0 || fullJobs.some(job => !job.ref) ? '' : fullJobs[0].ref
  const hasCurrentWork = item.jobs.some(job => job.kind === 'app' || job.kind === 'device')
  const release = hasCurrentWork ? store.reserveAppPublication(await pluginStateAppKey(appId)) : () => {}
  try {
    // History cannot consume the capacity or entire window needed to refresh
    // current settings. The reservation also funds the terminal complete write.
    const headroom = hasCurrentWork ? Math.min(2000, Math.max(0, deadline - Date.now()) / 4) : 0
    const result = await fullSync(source, store, appId, ref, deadline - headroom, cleanupPageBudgetLimit)
    if (!result.done) {
      await syncAppDuringHistoryScan(source, store, item)
      return { appId, ok: true, continuation: result.cursor, versionsChanged: true }
    }
    return { appId, ok: true, fullDone: true, removed: result.removed, versionsChanged: true }
  }
  finally {
    release()
  }
}

async function syncAppDuringHistoryScan(source: SourceReader, store: SyncStore, item: ClaimedApp) {
  if (!item.jobs.some(job => job.kind === 'app' || job.kind === 'device'))
    return
  const { doc } = await buildAppDoc(source, item.app_id)
  if (doc.exists)
    doc.manifest_ids = []
  await putJson(store, await pluginStateAppKey(item.app_id), doc)
}

async function syncApp(source: SourceReader, store: SyncStore, item: ClaimedApp, deadline: number, syncStatus: SyncStatus | null, cleanupPageBudgetLimit: () => number): Promise<AppOutcome> {
  const appId = item.app_id
  const completed: CompletedKey[] = []
  try {
    const refsOf = (kind: ClaimedApp['jobs'][number]['kind']) => item.jobs.filter(job => job.kind === kind).map(job => job.ref).filter(Boolean)
    const fullJobs = item.jobs.filter(job => job.kind === 'full')
    const versionNames = refsOf('version')
    const deviceIds = refsOf('device')
    const manifestIds = refsOf('manifest').map(Number).filter(id => Number.isSafeInteger(id) && id > 0)
    const wantsApp = item.jobs.some(job => job.kind === 'app') || deviceIds.length > 0
    const needsFull = fullJobs.length > 0 || Boolean(syncStatus && !syncStatus.fully_synced && !syncStatus.archived_full)

    // Single keys first: they read the database now, so they are never older
    // than what a concurrent full sync wrote.
    if (versionNames.length > 0)
      await syncVersionNames(source, store, appId, versionNames, ref => completed.push({ kind: 'version', ref }))
    if (deviceIds.length > 0)
      await syncDevices(source, store, appId, deviceIds)
    if (manifestIds.length > 0)
      await syncManifests(source, store, manifestIds, id => completed.push({ kind: 'manifest', ref: String(id) }))

    // A pending or failed history scan must not freeze current overrides,
    // channels, plan or app deletion. Publish the bounded app snapshot without
    // restarting that scan; missing independent dependencies use replicas.
    if (syncStatus?.pending_full || syncStatus?.archived_full) {
      await syncAppDuringHistoryScan(source, store, item)
      return { appId, ok: true, versionsChanged: versionNames.length > 0 }
    }

    if (needsFull)
      return await syncFullApp(source, store, item, fullJobs, deadline, cleanupPageBudgetLimit)

    if (wantsApp) {
      const written = await writeAppDoc(source, store, appId)
      if (written.continuation !== undefined)
        return { appId, ok: true, continuation: written.continuation, versionsChanged: versionNames.length > 0 }
      if (!written.doc.exists) {
        // Deleted app: clean its keys through a full sync (tombstone already written).
        return { appId, ok: true, continuation: '', versionsChanged: versionNames.length > 0 }
      }
    }
    return { appId, ok: true, versionsChanged: versionNames.length > 0 }
  }
  catch (error) {
    return { appId, ok: false, error, completed, deferred: isDeferredWork(error) }
  }
}

/** Inventory and cursor commits are separate: never hold a primary transaction
 * open while enumerating EU. CAS makes concurrent/replaced pages harmless. */
export async function inventoryPluginState(c: SyncContext, pg: Pg, deadline: number, kind: 'policy' | 'payload') {
  const prepared = await mutate(pg, db => preparePluginStateInventory.run(db, { kind }))
  const page = prepared.page as { after: string | null, required_commit_at: string, epoch: string | null, known_ids: string[] } | null
  if (!page)
    return
  try {
    const source = createPluginStateSourceReader(c, deadline, page.required_commit_at)
    const limit = kind === 'policy' ? 100 : 25
    const apps = await source.read(db => listPluginStateInventoryApps.run(db, {
      after: page.after ?? '',
      knownIds: page.known_ids,
      innerLimit: limit,
      outerLimit: limit,
    }))
    // Let Postgres order the merged page using the cursor/index collation.
    const ids = apps.map(app => app.app_id).filter((id): id is string => id !== null)
    await mutate(pg, db => commitPluginStateInventory.run(db, {
      kind,
      after: page.after,
      requiredCommitAt: page.required_commit_at,
      epoch: page.epoch,
      appIds: ids,
    }))
  }
  catch (error) {
    // No cursor or coverage ACK on lag/outage. The existing tick retries it.
    if (!(error instanceof PluginStateSourceUnavailable))
      throw error
    cloudlogErr({ message: 'plugin state inventory deferred', error: serializeError(error) })
  }
}

async function inventoryPluginStateSafely(c: SyncContext, pg: Pg, deadline: number, kind: 'policy' | 'payload', result: PluginStateDrainResult) {
  if (Date.now() >= deadline)
    return
  try {
    await inventoryPluginState(c, pg, deadline, kind)
  }
  catch (error) {
    result.failed++
    cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state inventory failed', kind, error: serializeError(error) })
  }
}

async function claim(pg: Pg): Promise<ClaimResult> {
  const row = await mutate(pg, db => claimPluginStateSync.run(db, { limit: CLAIM_LIMIT }))
  return (row.result as ClaimResult | null) ?? { status: 'empty' }
}

const immutableMetadataSchema = z.object({
  logical_key: z.string().min(1).max(512),
  generation: z.string().refine(isPluginStateGeneration),
  written_at: z.number().finite(),
})

/** KV listing is restricted to maintenance. A key is garbage only after the
 * reader-cache grace period and a strong R2 read proves it is not current. */
export async function collectPluginStateGarbage(namespace: KvStore, pointers: PointerStore, options: {
  budget: PublicationBudget
  cursor: string | null
  deadline: number
  now?: number
}) {
  const startCursor = options.cursor
  const limit = Math.min(512, Math.floor((options.budget.remaining - 1) / 2))
  if (limit <= 0)
    return { cursor: startCursor, complete: false, deleted: 0 }
  reserveProviderOperation(options.budget)
  const listed = await namespace.list({ prefix: IMMUTABLE_KEY_PREFIX, cursor: startCursor ?? undefined, limit })
  const now = options.now ?? Date.now()
  // Pointer generations are strictly monotonic, so memoizing per-run R2 reads
  // is safe: an already-superseded key can never become reachable again, and a
  // concurrently replaced key is conservatively retained until the next GC pass.
  const pointerReads = new Map<string, Promise<ReturnType<typeof parsePluginStatePointer> | null>>()
  const readPointer = (logicalKey: string) => {
    let pending = pointerReads.get(logicalKey)
    if (!pending) {
      reserveProviderOperation(options.budget)
      pending = (async () => {
        const object = await pointers.get(logicalKey)
        return object ? parsePluginStatePointer(await object.json()) : null
      })()
      pointerReads.set(logicalKey, pending)
    }
    return pending
  }
  let completed = true
  let deleted = 0
  await runLimited(listed.keys, KV_CONCURRENCY, async (key) => {
    if (Date.now() >= options.deadline) {
      completed = false
      return
    }
    const metadata = immutableMetadataSchema.safeParse(key.metadata)
    if (!metadata.success || metadata.data.written_at > now - IMMUTABLE_GC_AGE_MS)
      return
    if (key.name !== await pluginStateImmutableKey(metadata.data.logical_key, metadata.data.generation))
      return
    const pointer = await readPointer(metadata.data.logical_key)
    if (!pointer || pointer.kvKey === key.name)
      return
    const order = BigInt(pointer.generation) - BigInt(metadata.data.generation)
    // A missing/older pointer may still be waiting for this candidate's
    // publisher. Only a newer pointer or same-generation tombstone proves
    // this immutable key can never become reachable in a future CAS.
    if (order < 0n || (order === 0n && pointer.kvKey !== null))
      return
    reserveProviderOperation(options.budget)
    await namespace.delete(key.name)
    deleted++
  })
  // If a deadline interrupted the page, replay it next time. Completed
  // deletions are idempotent and no unvisited key falls behind the cursor.
  return {
    cursor: completed ? (listed.list_complete ? null : listed.cursor ?? startCursor) : startCursor,
    complete: completed && listed.list_complete,
    deleted,
  }
}

async function drainPluginStateGarbage(pg: Pg, namespace: KvStore, pointers: PointerStore, budget: PublicationBudget, deadline: number) {
  const claimed = await mutate(pg, db => claimPluginStateGc.run(db))
  const lease = claimed.result as { lease_token: string, cursor: string | null } | null
  if (!lease)
    return
  const progress = await collectPluginStateGarbage(namespace, pointers, { budget, deadline, cursor: lease.cursor })
  await mutate(pg, db => ackPluginStateGc.run(db, {
    leaseToken: lease.lease_token,
    cursor: progress.cursor,
    complete: progress.complete,
  }))
}

export interface PluginStateDrainResult {
  claims: number
  apps: number
  failed: number
}

/**
 * Claims, syncs and acknowledges batches until the queue is empty or the time
 * budget is spent. `purgeNow` also purges the edge cache tags directly (tests
 * and scripts wait for the sync to be visible).
 */
export async function drainPluginStateSync(c: SyncContext, options: { budgetMs?: number, purgeNow?: boolean } = {}): Promise<PluginStateDrainResult> {
  const namespace = getPluginStateStore(c)
  const pointers = getPluginStatePointers(c)
  const result: PluginStateDrainResult = { claims: 0, apps: 0, failed: 0 }
  if (!pointers)
    return result
  const budget: PublicationBudget = { remaining: PROVIDER_OPERATION_BUDGET }
  const sourceWork = createPluginStateSourceWork()
  const startedAt = Date.now()
  const deadline = startedAt + (options.budgetMs ?? DRAIN_BUDGET_MS)
  const policyDeadline = startedAt + Math.floor((deadline - startedAt) / 2)
  let pg: Awaited<ReturnType<typeof getPgClient>> | null = null
  try {
    pg = await getPgClient(c)
    const policyBudget: PublicationBudget = { remaining: POLICY_OPERATION_BUDGET }
    try {
      await drainServingPolicies(c, pg, pointers, policyBudget, policyDeadline, result)
    }
    catch (error) {
      result.failed++
      cloudlogErr({ requestId: c.get('requestId'), message: 'serving policy sync drain failed', error: serializeError(error) })
    }
    finally {
      // Policy-only recovery does not need KV or the payload switch. Charge
      // actual usage so payloads and GC can use every unused provider slot.
      budget.remaining -= POLICY_OPERATION_BUDGET - policyBudget.remaining
    }
    await inventoryPluginStateSafely(c, pg, deadline, 'policy', result)
    const switches = await mutate(pg, db => pluginStateSyncEnabled.run(db))
    if (!switches.enabled || !namespace)
      return result
    await inventoryPluginStateSafely(c, pg, deadline, 'payload', result)
    let busyRetries = 0
    while (Date.now() < deadline && budget.remaining > 0) {
      const claimed = await claim(pg)
      if (claimed.status === 'busy') {
        if (++busyRetries > MAX_BUSY_RETRIES)
          break
        await new Promise(resolve => setTimeout(resolve, 50))
        continue
      }
      busyRetries = 0
      if (claimed.status !== 'ok' || !claimed.apps?.length || !claimed.lease_token) {
        const wait = claimed.retry_after_ms
        if (claimed.status === 'empty' && wait && wait > 0 && Date.now() + wait < deadline) {
          await new Promise(resolve => setTimeout(resolve, wait))
          continue
        }
        break
      }
      if (!claimed.generation)
        throw new Error('plugin state claim has no publication generation')
      result.claims++

      // One bounded bookkeeping query owns the primary handle; parallel app
      // builders only own EU source handles.
      const syncStatuses = await readSyncStatuses(pg, claimed.apps)
      const appDeadline = Math.min(deadline, Date.now() + APP_BUDGET_MS)
      const batchBudget = budget.remaining
      let activeApps = claimed.apps.length
      const cleanupPageBudgetLimit = () => {
        const concurrent = Math.min(Math.max(activeApps, 1), APP_CONCURRENCY)
        if (concurrent <= 1)
          return budget.remaining
        const headroom = (concurrent - 1) * APP_SNAPSHOT_PUBLICATION_OPERATIONS
        const available = Math.max(0, budget.remaining - headroom)
        return Math.min(available, Math.max(CLEANUP_MIN_RESERVATION, Math.floor(batchBudget / concurrent)))
      }
      const outcomes = await runLimited(claimed.apps, APP_CONCURRENCY, async (item): Promise<AppOutcome> => {
        try {
          const store = createPluginStateSyncStore(namespace, pointers, claimed.generation!, budget)
          const source = createPluginStateSourceReader(c, deadline, item.required_commit_at, sourceWork)
          const outcome = await syncApp(source, store, item, appDeadline, syncStatuses.get(item.app_id) ?? null, cleanupPageBudgetLimit)
          // A prior attempt may have advanced a pointer without committing its
          // purge. Explicit reset repairs likewise invalidate conservatively.
          const retryOrReset = item.attempts > 1 || item.jobs.some(job => job.kind === 'full' && job.ref === '')
          return { ...outcome, appPublished: store.hasPublished(await pluginStateAppKey(item.app_id)), changed: store.changed || (retryOrReset && !isSourceDeferral(outcome.error)) }
        }
        finally {
          activeApps--
        }
      })
      const done = outcomes.filter(outcome => outcome.ok)
      const failed = outcomes.filter(outcome => !outcome.ok && !outcome.deferred)
      const deferred = outcomes.filter(outcome => outcome.deferred)
      for (const outcome of failed)
        cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state sync failed', app_id: outcome.appId, error: serializeError(outcome.error), failures: workFailureLeaves(outcome.error).map(serializeError) })
      for (const outcome of deferred) {
        if (isSourceDeferral(outcome.error))
          cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state source deferred', app_id: outcome.appId, error: serializeError(outcome.error), failures: workFailureLeaves(outcome.error).map(serializeError) })
      }

      // ACK validates the lease and persists the next cursor atomically. A
      // stale drain must never enqueue an older continuation after replacement.
      const continuations = Object.fromEntries(done.filter(outcome => outcome.continuation !== undefined).map(outcome => [outcome.appId, outcome.continuation]))
      await mutate(pg, db => ackPluginStateSyncProgress.run(db, {
        leaseToken: claimed.lease_token!,
        done: done.map(outcome => outcome.appId),
        failed: failed.map(outcome => outcome.appId),
        deferred: deferred.map(outcome => outcome.appId),
        retryAfterSeconds: 10,
        fullDone: done.filter(outcome => outcome.fullDone && !outcome.removed).map(outcome => outcome.appId),
        removed: done.filter(outcome => outcome.removed).map(outcome => outcome.appId),
        versionsChanged: done.filter(outcome => outcome.versionsChanged).map(outcome => outcome.appId),
        changedApps: outcomes.filter(outcome => outcome.changed).map(outcome => outcome.appId),
        continuations: continuations as JsonInput,
        appPublished: done.filter(outcome => outcome.appPublished).map(outcome => outcome.appId),
        completed: Object.fromEntries(outcomes.filter(outcome => outcome.completed?.length).map(outcome => [outcome.appId, outcome.completed])) as JsonInput,
      }))
      result.apps += done.length
      result.failed += failed.length

      const changedApps = outcomes.filter(outcome => outcome.changed).map(outcome => outcome.appId)
      // The isolated scope never invalidates database/control/snippet caches.
      if (options.purgeNow && changedApps.length > 0)
        await purgeUpdatesCacheTags(c, changedApps.flatMap(appId => [pluginStateAppCacheTag(appId), pluginStateSnippetAppCacheTag(appId)]))
      const allContinuations = outcomes.length > 0 && outcomes.every(outcome => outcome.ok && outcome.continuation !== undefined)
      const stalledOnBudget = (budget.remaining === batchBudget && done.length > 0 && done.every(outcome => outcome.continuation !== undefined))
        || (allContinuations && budget.remaining < CLEANUP_MIN_RESERVATION)
      if ((!claimed.has_more && Object.keys(continuations).length === 0) || deferred.length > 0 || stalledOnBudget)
        break
    }
    if (Date.now() < deadline && budget.remaining >= 3)
      await drainPluginStateGarbage(pg, namespace, pointers, budget, deadline)
  }
  catch (error) {
    result.failed++
    cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state sync drain failed', error: serializeError(error) })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
  if (result.claims > 0 || result.failed > 0)
    cloudlog({ requestId: c.get('requestId'), message: 'plugin state synced', ...result })
  return result
}

/** True when the enforced policy changed and its cached copies must be purged. */
async function publishClaimedServingPolicy(c: SyncContext, claim: ClaimedServingPolicy, pointers: PointerStore, budget: PublicationBudget, deadline: number): Promise<boolean> {
  const source = createPluginStateSourceReader(c, deadline, claim.required_commit_at)
  const row = await source.read(db => getPluginStateServingRegions.run(db, { appId: claim.app_id }))
  if (!row)
    return false
  const publish = createServingPolicyPublisher(pointers, claim.generation, budget)
  // Initialize a legacy baseline during preparation. Activation starts a
  // separate bounded pass over requested settings; UI remains pending.
  const policy = claim.active_epoch ? parseServingPolicy(row.serving_regions, row.serving_region_mode) : parseServingPolicy(undefined, undefined)
  const changed = await publish(claim.app_id, policy.regions, policy.mode, claim.active_epoch)
  // Each claim takes a new generation. A reclaimed job cannot tell whether a
  // lost earlier attempt (written, ACK not committed) already replaced the
  // policy it now sees as unchanged, so it keeps that attempt's purge. An
  // archived (then repaired or re-created) job carries it as purge_required.
  return changed || (claim.attempts ?? 1) > 1 || claim.purge_required === true
}

export async function drainServingPolicies(c: SyncContext, pg: Pg, pointers: PointerStore, budget: PublicationBudget, deadline: number, result: PluginStateDrainResult) {
  // Reserve for all five CAS attempts before taking a lease. The claim cap
  // also bounds deleted/no-op rows, which consume no provider operations.
  const maxClaims = Math.floor(budget.remaining / POLICY_PUBLICATION_OPERATIONS)
  for (let claimed = 0; claimed < maxClaims && Date.now() < deadline && budget.remaining >= POLICY_PUBLICATION_OPERATIONS; claimed++) {
    const [rawClaim] = await mutate(pg, db => claimServingPolicySyncSource.run(db))
    const claim = rawClaim && rawClaim.token && rawClaim.generation && rawClaim.app_id && rawClaim.required_commit_at
      ? {
          token: rawClaim.token,
          generation: rawClaim.generation,
          app_id: rawClaim.app_id,
          active_epoch: rawClaim.active_epoch,
          required_commit_at: rawClaim.required_commit_at,
          attempts: rawClaim.attempts ?? undefined,
          purge_required: rawClaim.purge_required ?? undefined,
        } satisfies ClaimedServingPolicy
      : undefined
    if (!claim)
      break
    result.claims++
    let ok = false
    let changed = false
    let deferred = false
    try {
      changed = await publishClaimedServingPolicy(c, claim, pointers, budget, deadline)
      ok = true
      result.apps++
    }
    catch (error) {
      deferred = isSourceDeferral(error)
      if (!deferred)
        result.failed++
      cloudlogErr({ message: 'serving policy sync failed', app_id: claim.app_id, error: serializeError(error) })
    }
    if (deferred)
      await mutate(pg, db => deferServingPolicySync.run(db, { token: claim.token }))
    else
      // A changed policy queues its edge purge (with re-purges) in the same
      // transaction that settles the job: cached copies cannot outlive it.
      await mutate(pg, db => ackServingPolicySync.run(db, { token: claim.token, ok, changed }))
    if (!ok)
      break
  }
}

export function shouldForwardPluginStateSync(c: SyncContext) {
  return !getPluginStatePointers(c)
    && Boolean(getEnv(c, 'CLOUDFLARE_FUNCTION_URL'))
    && c.req.header(FORWARDED_HEADER) !== '1'
}

async function forward(c: SyncContext, body: unknown) {
  return fetch(`${getEnv(c, 'CLOUDFLARE_FUNCTION_URL').replace(/\/$/, '')}/triggers/plugin_state_sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apisecret': getEnv(c, 'API_SECRET'), [FORWARDED_HEADER]: '1' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
  })
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const body = await parseBody<{ wake?: boolean, drain?: boolean, apps?: unknown } | null>(c).catch(() => null) ?? {}
  if (!getPluginStatePointers(c)) {
    if (!shouldForwardPluginStateSync(c))
      return c.json({ ...BRES, skipped: true })
    // No KV binding here (Supabase function): the Cloudflare API worker syncs.
    if (body.drain) {
      const response = await forward(c, body)
      return c.json(await response.json().catch(() => ({ ...BRES, forwarded: true })) as Record<string, unknown>, response.ok ? 200 : 502)
    }
    await backgroundTask(c, forward(c, body).then(response => response.body?.cancel()).catch((error: unknown) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state sync forward failed', error: serializeError(error) })
    }))
    return c.json({ ...BRES, forwarded: true })
  }

  const apps = Array.isArray(body.apps) ? body.apps.filter((value): value is string => typeof value === 'string' && value !== '') : []
  if (apps.length > 0) {
    const pg = await getPgClient(c)
    try {
      await mutate(pg, db => enqueuePluginStateFullSync.run(db, { appIds: apps }))
    }
    finally {
      closeClient(c, pg)
    }
  }

  if (body.drain)
    return c.json({ ...BRES, ...await drainPluginStateSync(c, { purgeNow: true }) })

  // Answer the wake right away; the drain runs in the background.
  await backgroundTask(c, drainPluginStateSync(c))
  return c.json(BRES)
})
