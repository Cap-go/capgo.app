// Loads an app's published plugin state into the Cache API of the data center
// this worker runs in. Each regional plugin worker has a placement hint, so it
// runs in one data center and every device request of that region reads that
// data center's cache. Calling each regional hostname after a publication
// therefore warms the cache device requests will read (see
// triggers/updates_cache_purge.ts and the `app prewarm` CLI command).
//
// Unlike a device request, a prewarm waits for R2 and KV (bounded below): it
// runs off the device path, so it can absorb a slow provider read.

import type { KVNamespace, R2Bucket, R2ObjectBody } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { PluginStatePointer } from './pluginStateFormat.ts'
import type { PushedPluginStateApp, PushedPluginStateEntry } from './pluginStatePushPrewarm.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { PLUGIN_STATE_CACHE } from './pluginState.ts'
import { isPluginStateGeneration, pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from './pluginStateFormat.ts'
import { PREWARM_CLEANUP_RESERVE_MS, PREWARM_CONNECTIONS, PREWARM_MANIFEST_CONCURRENCY, PREWARM_MAX_OPERATIONS } from './pluginStatePrewarmLimits.ts'
import { PREWARM_MAX_BUNDLES, prewarmBundles } from './pluginStatePushPrewarm.ts'
import { PluginStateMiss } from './pluginStateRegistry.ts'
import { buildPointerCacheRequest, deleteCachedPointer, putCachedPointer } from './pluginStateStore.ts'
import { parsePluginStateShareBps } from './pluginStateSwitch.ts'
import { parsePluginStateApp, parsePluginStateManifestStorage, parsePluginStatePointer, parsePluginStateVersion } from './pluginStateValidation.ts'
import { pluginStateAppCacheTag } from './updatesCacheTag.ts'
import { backgroundTask, getEnv } from './utils.ts'

/** Each provider read of a prewarm (R2 pointer, pointer body, KV value), within the app's budget. */
export const PREWARM_READ_TIMEOUT_MS = 2000
/** Default total budget of one app when the caller sets none. */
export const PREWARM_APP_BUDGET_MS = 6000
/** Off the device path: a slow lookup is still worth waiting for before deciding to write. */
const PREWARM_CACHE_LOOKUP_TIMEOUT_MS = 500
/** How long a prewarm waits for its own cache write before handing it to the background. */
const PREWARM_CACHE_PUT_TIMEOUT_MS = 500
/** Budget of the background check that follows a write that finished late. */
const PREWARM_LATE_WRITE_CHECK_MS = 2000

export { PREWARM_MAX_BUNDLES, prewarmBundles }

const notRemoved = '; entry not removed, it expires with its TTL'
const removalPending = '; entry removal still pending'
const removalSuffix = (removal: 'removed' | 'kept' | 'pending') => {
  if (removal === 'removed')
    return ''
  return removal === 'pending' ? removalPending : notRemoved
}
const MAX_ISOLATE_PUSH_REVISIONS = 512
const isolatePushRevisionsByCache = new WeakMap<object, Map<string, string>>()

interface ActivePushPut {
  revision: string | null
  settled: Promise<boolean>
}

const activePushPutsByCache = new WeakMap<object, Map<string, Set<ActivePushPut>>>()
const activePushDeletesByCache = new WeakMap<object, Map<string, Set<Promise<unknown>>>>()

function currentCacheIdentity(): object | null {
  if (typeof caches === 'undefined')
    return null
  const def = (caches as { default?: unknown }).default
  return def && typeof def === 'object' ? def : null
}

function registerActivePushPut(url: string, revision: string | null, running: Promise<boolean>): () => void {
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return () => undefined
  let byUrl = activePushPutsByCache.get(cacheObj)
  if (!byUrl) {
    byUrl = new Map()
    activePushPutsByCache.set(cacheObj, byUrl)
  }
  let set = byUrl.get(url)
  if (!set) {
    set = new Set()
    byUrl.set(url, set)
  }
  const entry: ActivePushPut = { revision, settled: running.catch(() => false) }
  set.add(entry)
  return () => {
    set.delete(entry)
    if (set.size === 0)
      byUrl.delete(url)
  }
}

async function waitForNewerActivePushPut(
  url: string,
  writtenRevision: string | null | undefined,
  endsAt: number,
): Promise<'none' | 'newer_landed' | 'pending'> {
  if (writtenRevision === undefined)
    return 'none'
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return 'none'
  const set = activePushPutsByCache.get(cacheObj)?.get(url)
  if (!set?.size)
    return 'none'
  const pending = [...set].filter(item => isStrictlyNewerGeneration(item.revision, writtenRevision))
  if (!pending.length)
    return 'none'
  const remaining = Math.min(PREWARM_CACHE_PUT_TIMEOUT_MS, endsAt - Date.now())
  if (remaining <= 0)
    return 'pending'
  const raced = await raceTimeout(Promise.all(pending.map(item => item.settled)), remaining)
  if (raced === 'timeout')
    return 'pending'
  return raced.some(Boolean) ? 'newer_landed' : 'none'
}

function registerActivePushDelete(url: string, pending: Promise<unknown>): () => void {
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return () => undefined
  let byUrl = activePushDeletesByCache.get(cacheObj)
  if (!byUrl) {
    byUrl = new Map()
    activePushDeletesByCache.set(cacheObj, byUrl)
  }
  let set = byUrl.get(url)
  if (!set) {
    set = new Set()
    byUrl.set(url, set)
  }
  set.add(pending)
  const cleanup = () => {
    set.delete(pending)
    if (set.size === 0)
      byUrl.delete(url)
  }
  void pending.then(cleanup, cleanup)
  return cleanup
}

async function awaitActivePushDeletes(url: string, endsAt: number): Promise<void> {
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return
  while (true) {
    const set = activePushDeletesByCache.get(cacheObj)?.get(url)
    if (!set?.size)
      return
    const remaining = endsAt - Date.now()
    if (remaining <= 0)
      return
    const current = [...set]
    const waited = await raceTimeout(Promise.allSettled(current), remaining)
    if (waited === 'timeout')
      return
  }
}

function getIsolatePushRevision(url: string): string | undefined {
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return undefined
  return isolatePushRevisionsByCache.get(cacheObj)?.get(url)
}

function recordIsolatePushRevision(url: string, revision: string | null) {
  if (revision === null || !isPluginStateGeneration(revision))
    return
  const cacheObj = currentCacheIdentity()
  if (!cacheObj)
    return
  let revisions = isolatePushRevisionsByCache.get(cacheObj)
  if (!revisions) {
    revisions = new Map()
    isolatePushRevisionsByCache.set(cacheObj, revisions)
  }
  const prev = revisions.get(url)
  if (prev && isPluginStateGeneration(prev) && BigInt(prev) >= BigInt(revision))
    return
  revisions.delete(url)
  revisions.set(url, revision)
  if (revisions.size > MAX_ISOLATE_PUSH_REVISIONS) {
    const oldest = revisions.keys().next().value
    if (oldest !== undefined)
      revisions.delete(oldest)
  }
}

function isStrictlyNewerGeneration(candidate: string | null | undefined, written: string | null): boolean {
  if (!candidate || !isPluginStateGeneration(candidate))
    return false
  if (written === null || !isPluginStateGeneration(written))
    return true
  return BigInt(candidate) > BigInt(written)
}

export interface PluginStatePrewarmResult {
  app_id: string
  /** Publication generation of the app document; null when none is published. */
  revision: string | null
  /**
   * Distinct documents whose cache write was accepted (cache.put resolved) and
   * reconciled. Cloudflare does not confirm storage on put, so this counts
   * accepted writes, not entries proven present. Current entries are kept.
   */
  cached: number
  skipped?: 'disabled' | 'unavailable' | 'unpublished' | 'budget'
  error?: string
}

/**
 * Budget of one prewarm call, shared by every app and retry in it: the
 * provider and cache operations it may still start (so even a publication that
 * keeps moving cannot push the call past the per-invocation operation limits),
 * and its manifest load slots (so large manifests cannot exhaust memory).
 */
interface Slots {
  open: number
  /** Each waiter takes a handed-off slot (true) or declines it once past its deadline (false). */
  waiting: (() => boolean)[]
}

export interface PrewarmOperations {
  used: number
  max: number
  /** Manifest loads (memory). */
  manifests: Slots
  /** R2, KV and Cache API operations in flight (invocation connections). */
  connections: Slots
}

export function prewarmOperations(max = PREWARM_MAX_OPERATIONS): PrewarmOperations {
  return { used: 0, max, manifests: { open: 0, waiting: [] }, connections: { open: 0, waiting: [] } }
}

/** Take a slot, waiting at most until `endsAt` (false: not admitted in time). */
function acquire(slots: Slots, limit: number, endsAt: number): Promise<boolean> {
  // Every admission checks the deadline, the free-slot path included.
  const wait = endsAt - Date.now()
  if (wait <= 0)
    return Promise.resolve(false)
  if (slots.open < limit) {
    slots.open++
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const admit = () => {
      clearTimeout(timer)
      // A handoff after the deadline is declined, and goes to the next waiter.
      const admitted = Date.now() < endsAt
      resolve(admitted)
      return admitted
    }
    const timer = setTimeout(() => {
      const index = slots.waiting.indexOf(admit)
      if (index >= 0)
        slots.waiting.splice(index, 1)
      resolve(false)
    }, wait)
    slots.waiting.push(admit)
  })
}

/** Hand the slot to the next waiter still within its deadline, or free it. */
function release(slots: Slots) {
  for (let next = slots.waiting.shift(); next; next = slots.waiting.shift()) {
    if (next())
      return
  }
  slots.open--
}

/** Slot primitives, exported for their unit tests only. */
export const prewarmSlotsForTests = { acquire, release }

/**
 * Run one manifest load once the call has a free manifest slot. `hold` keeps
 * the slot past `run` until a still-pending write (and any late check or
 * repair it triggers) settles: a timed-out write keeps its payload in memory,
 * so it must keep counting against the manifest limit.
 */
async function withManifestSlot<T>(ops: PrewarmOperations, endsAt: number, run: (hold: (pending: Promise<unknown>) => void) => Promise<T>): Promise<T> {
  if (!await acquire(ops.manifests, PREWARM_MANIFEST_CONCURRENCY, endsAt))
    throw new PluginStateMiss('prewarm budget exhausted')
  let holders = 1
  const done = () => {
    holders--
    if (holders === 0)
      release(ops.manifests)
  }
  const hold = (pending: Promise<unknown>) => {
    holders++
    pending.then(done, done)
  }
  try {
    return await run(hold)
  }
  finally {
    done()
  }
}

function spend(ops: PrewarmOperations) {
  if (ops.used >= ops.max)
    throw new PluginStateMiss('prewarm operation budget exhausted')
  ops.used++
}

/**
 * Start one R2, KV or Cache API operation once the call holds a connection
 * slot (waiting no longer than `endsAt`), and keep the slot until the
 * operation settles, even after a caller stopped waiting for it.
 */
async function startOperation<T>(ops: PrewarmOperations, endsAt: number, operation: () => Promise<T>): Promise<{ running: Promise<T> }> {
  spend(ops)
  if (!await acquire(ops.connections, PREWARM_CONNECTIONS, endsAt))
    throw new PluginStateMiss('prewarm budget exhausted')
  // Through then(): a synchronous throw becomes a rejection, which still frees the slot.
  const running = Promise.resolve().then(operation)
  running.then(() => release(ops.connections), () => release(ops.connections))
  // Wrapped: an async function returning the promise itself would wait for it.
  return { running }
}

/**
 * One provider read. Its PREWARM_READ_TIMEOUT_MS timer starts once it holds a
 * connection slot, so queueing behind this call's own reads is not counted
 * against the provider; the whole read still stops at `budgetEndsAt`.
 */
async function deadline<T>(read: () => Promise<T>, what: string, budgetEndsAt: number, ops: PrewarmOperations, dispose?: (abandoned: T) => void): Promise<T> {
  if (budgetEndsAt - Date.now() <= 0)
    throw new PluginStateMiss('prewarm budget exhausted')
  const { running } = await startOperation(ops, budgetEndsAt, read)
  // A result that arrives after this read gave up is disposed (an R2 body is cancelled).
  const abandon = () => {
    void running.then(value => dispose?.(value), () => undefined)
  }
  const remaining = Math.min(PREWARM_READ_TIMEOUT_MS, budgetEndsAt - Date.now())
  if (remaining <= 0) {
    abandon()
    throw new PluginStateMiss('prewarm budget exhausted')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    running,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        abandon()
        reject(new PluginStateMiss(`${what} timed out`))
      }, remaining)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** Free an R2 object body nobody will read. */
function discardObject(object: R2ObjectBody | null) {
  void object?.body?.cancel().catch(() => undefined)
}

/** The pointer behind an R2 object; its body is cancelled when the read does not get to consume it. */
async function readPointerObject(pointers: R2Bucket, logicalKey: string, budgetEndsAt: number, ops: PrewarmOperations): Promise<PluginStatePointer | null> {
  const object = await deadline(() => pointers.get(logicalKey), 'publication index', budgetEndsAt, ops, discardObject)
  if (!object)
    return null
  try {
    return parsePluginStatePointer(await deadline(() => object.json<unknown>(), 'publication index body', budgetEndsAt, ops))
  }
  catch (error) {
    // Refused (no budget or slot) or timed out before the body was consumed.
    discardObject(object)
    throw error
  }
}

/** Generation the R2 pointer publishes now (null: no pointer). */
async function readPublishedGeneration(pointers: R2Bucket, logicalKey: string, budgetEndsAt: number, ops: PrewarmOperations): Promise<string | null> {
  return (await readPointerObject(pointers, logicalKey, budgetEndsAt, ops))?.generation ?? null
}

/** Read an immutable KV value named by a validated pointer. */
async function readPublishedKvValue(store: KVNamespace, kvKey: string, budgetEndsAt: number, ops: PrewarmOperations): Promise<unknown> {
  const value = await deadline(() => store.get<unknown>(kvKey, { type: 'json', cacheTtl: 30 }), 'published value', budgetEndsAt, ops)
  if (value === null)
    throw new PluginStateMiss('published value not propagated')
  return value
}

/** Read and JSON-parse a cached response body within `timeoutMs`, cancelling its stream on timeout. */
async function readBoundedCacheJson(response: Response, timeoutMs: number): Promise<{ ok: true, value: unknown } | { ok: false, timedOut: boolean }> {
  if (timeoutMs <= 0) {
    void response.body?.cancel().catch(() => undefined)
    return { ok: false, timedOut: true }
  }
  const reader = response.body?.getReader()
  if (!reader)
    return { ok: false, timedOut: false }
  const read = async () => {
    const decoder = new TextDecoder()
    const chunks: string[] = []
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done)
          break
        chunks.push(decoder.decode(value, { stream: true }))
      }
      chunks.push(decoder.decode())
      return JSON.parse(chunks.join('')) as unknown
    }
    finally {
      reader.releaseLock()
    }
  }
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const decode = read()
  let parsed: unknown
  try {
    parsed = await Promise.race([
      decode,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          void reader.cancel().catch(() => undefined)
          resolve('timeout')
        }, timeoutMs)
      }),
    ])
  }
  catch {
    return { ok: false, timedOut: false }
  }
  finally {
    clearTimeout(timer)
  }
  if (timedOut || parsed === 'timeout') {
    void decode.catch(() => undefined)
    return { ok: false, timedOut: true }
  }
  return { ok: true, value: parsed }
}

/** Decode a cached `{ v }` document envelope when keeping an already-current cache entry. */
async function readCachedDocumentValue<T>(response: Response, parse: (value: unknown) => T, timeoutMs: number): Promise<{ ok: true, value: T | null } | { ok: false }> {
  const decoded = await readBoundedCacheJson(response, timeoutMs)
  if (!decoded.ok)
    return { ok: false }
  const envelope = decoded.value
  if (!envelope || typeof envelope !== 'object' || !('v' in envelope))
    return { ok: false }
  try {
    return { ok: true, value: envelope.v === null ? null : parse(envelope.v) }
  }
  catch {
    return { ok: false }
  }
}

type CachedPointerState
  = | { status: 'unavailable' }
    | { status: 'missing' }
    | { status: 'corrupt' }
    | { status: 'present', revision: string | null }

/** Inspect the cached pointer envelope under the call's operation budget to detect incomplete equal-generation pairs. */
async function readCachedPointerRevision(
  helper: CacheHelper,
  logicalKey: string,
  tags: readonly string[],
  endsAt: number,
  ops: PrewarmOperations,
): Promise<CachedPointerState> {
  const { running: lookup } = await startOperation(ops, endsAt, () => helper.lookupResponse(buildPointerCacheRequest(helper, logicalKey, tags)))
  const lookupMs = Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, endsAt - Date.now())
  const looked = lookupMs > 0 ? await raceTimeout(lookup, lookupMs) : 'timeout'
  if (looked === 'timeout') {
    void lookup.then(response => response?.body?.cancel()).catch(() => undefined)
    return { status: 'unavailable' }
  }
  if (looked === undefined)
    return { status: 'unavailable' }
  if (looked === null)
    return { status: 'missing' }
  const decoded = await readBoundedCacheJson(looked, Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, endsAt - Date.now()))
  if (!decoded.ok)
    return decoded.timedOut ? { status: 'unavailable' } : { status: 'corrupt' }
  if (!decoded.value || typeof decoded.value !== 'object' || !Object.hasOwn(decoded.value, 'p'))
    return { status: 'corrupt' }
  const rawPointer = (decoded.value as { p: unknown }).p
  if (rawPointer === null)
    return { status: 'present', revision: null }
  try {
    return { status: 'present', revision: parsePluginStatePointer(rawPointer).generation }
  }
  catch {
    return { status: 'corrupt' }
  }
}

interface WarmTarget<T> {
  layout: { path: string, ttlSeconds: number }
  params: Record<string, string>
  kvKey: string
  parse: (value: unknown) => T
  /** True only when the caller inspects the returned document (the app doc). */
  needsValue?: boolean
  /** Keeps the target's manifest slot until a pending write settles (manifests only). */
  hold?: (pending: Promise<unknown>) => void
}

/**
 * True when the cached entry may be replaced by a read of `published`.
 * Generations only grow, so an entry that this lookup sees holding the same or
 * a newer generation is kept. The lookup and the write are not atomic: a newer
 * entry stored in between is handled by the pointer check after the write
 * (see `reconcile` in prewarmPluginStateApp).
 */
export function shouldReplaceCachedGeneration(current: string | null | undefined, published: string | null) {
  // No entry (undefined): a cold fill always writes.
  if (current === undefined)
    return true
  // Nothing published: never newer than what is cached.
  if (published === null)
    return false
  // A cached miss, or an entry without a readable generation.
  if (current === null || !isPluginStateGeneration(current))
    return true
  return BigInt(published) > BigInt(current)
}

/**
 * Warm one app in this data center: its app document, then the bundle-name
 * and manifest documents of the bundles its channels serve. A cache entry that
 * already holds the published generation is left untouched. Every provider
 * read stops at `budgetEndsAt` (epoch ms), so the caller's timeout holds.
 */
export async function prewarmPluginStateApp(c: Context, appId: string, budgetEndsAt = Date.now() + PREWARM_APP_BUDGET_MS, ops = prewarmOperations()): Promise<PluginStatePrewarmResult> {
  const store = (c.env as { PLUGIN_STATE?: KVNamespace } | undefined)?.PLUGIN_STATE
  const pointers = (c.env as { PLUGIN_STATE_POINTERS?: R2Bucket } | undefined)?.PLUGIN_STATE_POINTERS
  if (!store || !pointers)
    return { app_id: appId, revision: null, cached: 0, skipped: 'unavailable' }
  // Reads off in this region: nothing would read the warmed entries.
  if (parsePluginStateShareBps(getEnv(c, 'PLUGIN_STATE_KV')) === 0)
    return { app_id: appId, revision: null, cached: 0, skipped: 'disabled' }

  const helper = new CacheHelper(c)
  const tags = [pluginStateAppCacheTag(appId)]
  /** Cache keys this call left holding the published generation (each counted once). */
  const warmed = new Set<string>()

  /**
   * Reads and writes stop PREWARM_CLEANUP_RESERVE_MS before `endsAt`, so a
   * cleanup delete always has time left inside the call budget.
   */
  const warm = async <T>(target: WarmTarget<T>, attempt: number, endsAt: number): Promise<{ value: T | null, revision: string | null }> => {
    const workEndsAt = endsAt - PREWARM_CLEANUP_RESERVE_MS
    const request = helper.buildRequest(target.layout.path, target.params)
    const pointer = await readPointerObject(pointers, target.kvKey, workEndsAt, ops)
    const revision = pointer?.generation ?? null
    let kvKey: string | null = null
    if (pointer && pointer.kvKey !== null) {
      if (pointer.kvKey !== await pluginStateImmutableKey(target.kvKey, pointer.generation))
        throw new PluginStateMiss('publication pointer identity mismatch')
      kvKey = pointer.kvKey
    }
    // Check the Cache API before reading the KV value so already-warm entries
    // skip the KV GET (and avoid loading multi-MiB manifests into memory).
    // Unbounded underneath: the slot is held until cache.match really settles,
    // even when this lookup stops waiting for it.
    const { running: lookup } = await startOperation(ops, workEndsAt, () => helper.lookupResponse(request))
    const lookupMs = Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, workEndsAt - Date.now())
    const looked = lookupMs > 0 ? await raceTimeout(lookup, lookupMs) : 'timeout'
    if (looked === 'timeout')
      void lookup.then(response => response?.body?.cancel()).catch(() => undefined)
    const current = looked === 'timeout' ? undefined : looked
    // Unknown cache state: an existing newer entry must not be overwritten blindly.
    if (current === undefined)
      throw new PluginStateMiss('cache lookup unavailable')
    const currentRevision = current ? current.headers.get(PLUGIN_STATE_CACHE.revisionHeader) : undefined
    if (!shouldReplaceCachedGeneration(currentRevision, revision)) {
      if (!target.needsValue) {
        void current?.body?.cancel().catch(() => undefined)
        return { value: null, revision }
      }
      if (current) {
        const cachedDoc = await readCachedDocumentValue(current, target.parse, Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, workEndsAt - Date.now()))
        if (cachedDoc.ok)
          return { value: cachedDoc.value, revision }
      }
      const rawValue = kvKey === null ? null : await readPublishedKvValue(store, kvKey, workEndsAt, ops)
      return { value: rawValue === null ? null : target.parse(rawValue), revision }
    }
    void current?.body?.cancel().catch(() => undefined)
    const rawValue = kvKey === null ? null : await readPublishedKvValue(store, kvKey, workEndsAt, ops)
    const value = rawValue === null ? null : target.parse(rawValue)
    // No write starts once the budget is spent: it could only end as a timeout.
    if (workEndsAt - Date.now() <= 0)
      throw new PluginStateMiss('prewarm budget exhausted')
    // Unbounded here: the race below keeps hold of a write that finishes late.
    const { running: put } = await startOperation(ops, workEndsAt, () => helper.putJson(request, { v: value }, target.layout.ttlSeconds, {
      tags,
      headers: revision ? { [PLUGIN_STATE_CACHE.revisionHeader]: revision } : undefined,
    }))
    target.hold?.(put)
    // No write may run past the budget's work window: it could only end as a timeout.
    const putMs = Math.min(PREWARM_CACHE_PUT_TIMEOUT_MS, workEndsAt - Date.now())
    const stored = putMs > 0 ? await raceTimeout(put, putMs) : 'timeout'
    if (stored === 'timeout') {
      // The write may still land, after this call returns. Check it then, and
      // when the pointer moved, overwrite it with the newer generation.
      const late = put.then(async (landed) => {
        const lateEndsAt = Date.now() + PREWARM_LATE_WRITE_CHECK_MS
        const check = landed ? await reconcile(request, target.kvKey, revision, lateEndsAt) : 'current'
        if (check !== 'current')
          await repair(target, attempt + 1, lateEndsAt, check)
      }).catch((error: unknown) => {
        // The response already reported the timeout: this log is the only trace.
        cloudlog({ requestId: c.get('requestId'), message: 'plugin state prewarm late write not reconciled', app_id: appId, document: target.layout.path, error: errorMessage(error) })
      })
      // A manifest keeps its slot through the late check and repair as well.
      target.hold?.(late)
      void backgroundTask(c, late)
      throw new PluginStateMiss('cache write timed out')
    }
    if (!stored)
      throw new PluginStateMiss('cache write failed')
    // The Cache API has no conditional put, so a newer entry stored between the
    // lookup and this put could have been replaced. Such an entry comes from a
    // publication that is already visible in the strongly consistent pointer:
    // if the pointer moved past what was written, warm again with the newer one.
    const check = await reconcile(request, target.kvKey, revision, endsAt)
    if (check !== 'current') {
      warmed.delete(request.url)
      return repair(target, attempt + 1, endsAt, check)
    }
    warmed.add(request.url)
    return { value, revision }
  }

  /**
   * The pointer moved past a written entry. Writing the newer generation repairs
   * it even when its delete failed ('kept'). A delete still pending could remove
   * that newer write later, so no repair starts then. When the repair cannot
   * happen (retries spent, KV not propagated yet, budget gone), the error says
   * whether the stale entry was removed.
   */
  const repair = async <T>(target: WarmTarget<T>, attempt: number, endsAt: number, check: 'removed' | 'kept' | 'pending'): Promise<{ value: T | null, revision: string | null }> => {
    if (check === 'pending')
      throw new PluginStateMiss(`publication moved during the prewarm${removalPending}`)
    if (attempt > 2)
      throw new PluginStateMiss(`publication kept moving during the prewarm${check === 'kept' ? notRemoved : ''}`)
    try {
      return await warm(target, attempt, endsAt)
    }
    catch (error) {
      if (check === 'kept' && !errorMessage(error).endsWith(notRemoved))
        throw new PluginStateMiss(`${errorMessage(error).replace(/^plugin state missing: /, '')}${notRemoved}`)
      throw error
    }
  }

  /** Delete an entry, waiting no longer than `endsAt` allows. */
  const remove = async (request: Request, endsAt: number): Promise<'removed' | 'kept' | 'pending'> => {
    const started = await startOperation(ops, endsAt, () => helper.delete(request)).catch(() => null)
    // Never started (out of operations, or no slot before the deadline):
    // nothing is in flight, so the entry simply stays.
    if (!started)
      return 'kept'
    const removed = await raceTimeout(started.running, endsAt - Date.now())
    if (removed === 'timeout') {
      const deleteLate = started.running.catch(() => false)
      void backgroundTask(c, deleteLate)
      return 'pending'
    }
    return removed ? 'removed' : 'kept'
  }

  /**
   * After a write of `written`: 'current' when the pointer still publishes it.
   * When the pointer moved past it, the entry is deleted ('removed'; 'kept' if
   * the delete failed; 'pending' if it did not finish by `endsAt`) so nothing
   * stale is left even without a retry. When the pointer cannot be read, the
   * entry is deleted (a cold miss is safe, a stale entry is not) and this throws.
   */
  const reconcile = async (request: Request, logicalKey: string, written: string | null, endsAt: number): Promise<'current' | 'removed' | 'kept' | 'pending'> => {
    let latest: string | null
    try {
      latest = await readPublishedGeneration(pointers, logicalKey, endsAt - PREWARM_CLEANUP_RESERVE_MS, ops)
    }
    catch {
      // Neither the pointer nor the cache can be trusted: only the next
      // publication's purge and prewarm, or the document TTL, repair the entry.
      warmed.delete(request.url)
      const removal = await remove(request, endsAt)
      throw new PluginStateMiss(`publication check after write unavailable${removalSuffix(removal)}`)
    }
    if (latest === null || (written !== null && BigInt(latest) <= BigInt(written)))
      return 'current'
    return remove(request, endsAt)
  }

  const warmTarget = <T>(target: WarmTarget<T>) => warm(target, 0, budgetEndsAt)
  try {
    const app = await warmTarget({ layout: PLUGIN_STATE_CACHE.app, params: { app_id: appId }, kvKey: await pluginStateAppKey(appId), parse: parsePluginStateApp, needsValue: true })
    if (app.value?.app_id !== appId || !app.value.exists)
      return { app_id: appId, revision: app.revision, cached: warmed.size, skipped: app.value ? undefined : 'unpublished' }
    const manifestIds = new Set(app.value.manifest_ids ?? [])
    const bundles = prewarmBundles(app.value)
    // Bundle documents are only written, never used here: drop each value as
    // soon as it is cached, and load manifests through the call's slots.
    const results = await Promise.allSettled(bundles.flatMap(bundle => [
      pluginStateVersionKey(appId, bundle.name)
        .then(kvKey => warmTarget({ layout: PLUGIN_STATE_CACHE.version, params: { app_id: appId, name: bundle.name }, kvKey, parse: parsePluginStateVersion }))
        .then(() => undefined),
      ...(manifestIds.has(bundle.id)
        ? [withManifestSlot(ops, budgetEndsAt, hold => warmTarget({ layout: PLUGIN_STATE_CACHE.manifest, params: { app_id: appId, version_id: String(bundle.id) }, kvKey: pluginStateManifestKey(bundle.id), parse: parsePluginStateManifestStorage, hold }))
            .then(() => undefined)]
        : []),
    ]))
    const failed = results.find(result => result.status === 'rejected')
    return { app_id: appId, revision: app.revision, cached: warmed.size, error: failed ? errorMessage(failed.reason) : undefined }
  }
  catch (error) {
    return { app_id: appId, revision: null, cached: warmed.size, error: errorMessage(error) }
  }
}

/**
 * Apply an app's pre-assembled EU plugin state directly into this colo's
 * Cache API (documents and cached pointers), guarding against overwriting an
 * equal or newer cached revision and reconciling post-write (including late
 * writes) so overlapping publications never leave stale doc or pointer entries.
 */
export async function applyPushedPluginStateApp(
  c: Context,
  pushedApp: PushedPluginStateApp,
  budgetEndsAt = Date.now() + PREWARM_APP_BUDGET_MS,
  ops = prewarmOperations(),
): Promise<PluginStatePrewarmResult> {
  if (parsePluginStateShareBps(getEnv(c, 'PLUGIN_STATE_KV')) === 0)
    return { app_id: pushedApp.app_id, revision: null, cached: 0, skipped: 'disabled' }

  const pointers = (c.env as { PLUGIN_STATE_POINTERS?: R2Bucket } | undefined)?.PLUGIN_STATE_POINTERS
  const helper = new CacheHelper(c)
  const tags = [pluginStateAppCacheTag(pushedApp.app_id)]
  const warmed = new Set<string>()
  const workEndsAt = budgetEndsAt - PREWARM_CLEANUP_RESERVE_MS
  let keptAppRevision: string | null = pushedApp.revision
  let appSuperseded = false

  const deleteDocOnly = async (
    request: Request,
    endsAt: number,
    hold?: (pending: Promise<unknown>) => void,
  ): Promise<'removed' | 'kept' | 'pending'> => {
    const docStarted = await startOperation(ops, endsAt, () => helper.delete(request)).catch(() => null)
    const docRes = docStarted
      ? await raceTimeout(docStarted.running, endsAt - Date.now())
      : false
    if (docRes === 'timeout') {
      const docLate = docStarted!.running.catch(() => false)
      hold?.(docLate)
      void backgroundTask(c, docLate)
      return 'pending'
    }
    return docRes ? 'removed' : 'kept'
  }

  const removeEntry = async (
    request: Request,
    logicalKey: string,
    endsAt: number,
    hold?: (pending: Promise<unknown>) => void,
    writtenRevision?: string | null,
  ): Promise<'removed' | 'kept' | 'pending'> => {
    warmed.delete(request.url)
    const runDocFallbackOp = <T>(op: () => Promise<T>): Promise<{ ok: true, value: T } | { ok: false }> =>
      startOperation(
        ops,
        Date.now() + PREWARM_LATE_WRITE_CHECK_MS,
        op,
      ).then(
        docStarted => docStarted.running.then(value => ({ ok: true as const, value }), () => ({ ok: false as const })),
        () => ({ ok: false as const }),
      )

    const logLateCleanupIncomplete = (reason: string) => {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin state push prewarm late write not reconciled',
        app_id: pushedApp.app_id,
        document: new URL(request.url).pathname,
        error: reason,
      })
    }

    const checkReplacementDocState = async (checkEndsAt: number): Promise<'newer' | 'missing' | 'stale' | 'unavailable'> => {
      if (writtenRevision === undefined)
        return 'stale'
      const newerPut = await waitForNewerActivePushPut(request.url, writtenRevision, checkEndsAt)
      if (newerPut === 'newer_landed')
        return 'newer'
      if (newerPut === 'pending')
        return 'unavailable'
      // Inspect the actual cached document rather than the isolate high-water mark:
      // an older stalled put can land after a newer push and overwrite the cache.
      const lookupPromise = runDocFallbackOp(() => helper.lookupResponse(request))
      const looked = await raceTimeout(lookupPromise, Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, checkEndsAt - Date.now()))
      if (looked === 'timeout') {
        void lookupPromise.then((res) => {
          if (res.ok)
            void res.value?.body?.cancel().catch(() => undefined)
        }).catch(() => undefined)
        return 'stale'
      }
      if (!looked.ok)
        return 'unavailable'
      if (!looked.value)
        return 'missing'
      const docRevision = looked.value.headers.get(PLUGIN_STATE_CACHE.revisionHeader)
      void looked.value.body?.cancel().catch(() => undefined)
      return isStrictlyNewerGeneration(docRevision, writtenRevision) ? 'newer' : 'stale'
    }

    const deleteDocFallback = async () => {
      const cleanupEndsAt = Date.now() + PREWARM_LATE_WRITE_CHECK_MS
      const scope = (async () => {
        // Preserve any strictly newer replacement document written while pointer deletion
        // was pending; if capacity is unavailable, report incomplete cleanup inside budget.
        const docState = await checkReplacementDocState(cleanupEndsAt)
        if (docState === 'newer')
          return false
        if (docState === 'missing')
          return true
        if (docState === 'unavailable') {
          logLateCleanupIncomplete('cleanup capacity unavailable')
          return false
        }
        const deleted = await runDocFallbackOp(() => helper.delete(request))
        if (!deleted.ok) {
          logLateCleanupIncomplete('cleanup capacity unavailable')
          return false
        }
        if (!deleted.value) {
          logLateCleanupIncomplete('cache delete failed')
          return false
        }
        return true
      })()
      registerActivePushDelete(request.url, scope)
      return scope
    }

    const pointerStarted = await startOperation(ops, endsAt, () => deleteCachedPointer(helper, logicalKey, tags)).catch(() => null)
    const pointerRes = pointerStarted
      ? await raceTimeout(pointerStarted.running, endsAt - Date.now())
      : false
    if (pointerRes === 'timeout') {
      const docCleanup = pointerStarted!.running.then(
        async (deleted) => {
          if (deleted)
            await deleteDocFallback()
        },
        () => undefined,
      )
      hold?.(docCleanup)
      void backgroundTask(c, docCleanup)
      return 'pending'
    }
    if (!pointerRes)
      return 'kept'
    return deleteDocOnly(request, endsAt, hold)
  }

  const reconcilePushedEntry = async (
    request: Request,
    logicalKey: string,
    written: string | null,
    endsAt: number,
    hold?: (pending: Promise<unknown>) => void,
  ): Promise<'current' | 'removed' | 'kept' | 'pending'> => {
    if (isStrictlyNewerGeneration(getIsolatePushRevision(request.url), written))
      return removeEntry(request, logicalKey, endsAt, hold, written)
    if (pointers) {
      let latest: string | null
      try {
        latest = await readPublishedGeneration(pointers, logicalKey, endsAt - PREWARM_CLEANUP_RESERVE_MS, ops)
      }
      catch {
        const removal = await removeEntry(request, logicalKey, endsAt, hold, written)
        throw new PluginStateMiss(`publication check after write unavailable${removalSuffix(removal)}`)
      }
      if (isStrictlyNewerGeneration(latest, written))
        return removeEntry(request, logicalKey, endsAt, hold, written)
    }
    recordIsolatePushRevision(request.url, written)
    return 'current'
  }

  /** Reconcile a landed cached pointer directly against R2 without waiting on a stalled document write. */
  const reconcilePointerOnly = async (
    request: Request,
    logicalKey: string,
    written: string | null,
    endsAt: number,
    hold?: (pending: Promise<unknown>) => void,
  ): Promise<'current' | 'removed' | 'kept' | 'pending'> => {
    let stale = isStrictlyNewerGeneration(getIsolatePushRevision(request.url), written)
    if (!stale && pointers) {
      try {
        const latest = await readPublishedGeneration(pointers, logicalKey, endsAt - PREWARM_CLEANUP_RESERVE_MS, ops)
        stale = isStrictlyNewerGeneration(latest, written)
      }
      catch {
        stale = true
      }
    }
    if (!stale)
      return 'current'
    const cachedPointer = await readCachedPointerRevision(helper, logicalKey, tags, endsAt, ops).catch(() => ({ status: 'unavailable' as const }))
    if (cachedPointer.status === 'present' && isStrictlyNewerGeneration(cachedPointer.revision, written))
      return 'kept'
    const pointerStarted = await startOperation(ops, endsAt, () => deleteCachedPointer(helper, logicalKey, tags)).catch(() => null)
    const pointerRes = pointerStarted
      ? await raceTimeout(pointerStarted.running, endsAt - Date.now())
      : false
    if (pointerRes === 'timeout') {
      const pointerDeleteLate = pointerStarted!.running.catch(() => false)
      hold?.(pointerDeleteLate)
      void backgroundTask(c, pointerDeleteLate)
      return 'pending'
    }
    return pointerRes ? 'removed' : 'kept'
  }

  const writeEntry = async (entry: PushedPluginStateEntry, hold?: (pending: Promise<unknown>) => void): Promise<void> => {
    const layout = PLUGIN_STATE_CACHE[entry.kind]
    const request = helper.buildRequest(layout.path, entry.params)
    if (workEndsAt - Date.now() <= 0)
      throw new PluginStateMiss('prewarm budget exhausted')

    // Never overwrite a newer revision already recorded in this isolate or Cache API.
    const isolatedRevision = getIsolatePushRevision(request.url)
    if (isStrictlyNewerGeneration(isolatedRevision, entry.revision)) {
      if (entry.kind === 'app') {
        keptAppRevision = isolatedRevision ?? null
        appSuperseded = true
      }
      return
    }

    const { running: lookup } = await startOperation(ops, workEndsAt, () => helper.lookupResponse(request))
    const lookupMs = Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, workEndsAt - Date.now())
    const looked = lookupMs > 0 ? await raceTimeout(lookup, lookupMs) : 'timeout'
    if (looked === 'timeout')
      void lookup.then(response => response?.body?.cancel()).catch(() => undefined)
    const current = looked === 'timeout' ? undefined : looked
    if (current === undefined)
      throw new PluginStateMiss('cache lookup unavailable')
    const currentRevision = current ? current.headers.get(PLUGIN_STATE_CACHE.revisionHeader) : undefined
    void current?.body?.cancel().catch(() => undefined)
    if (!shouldReplaceCachedGeneration(currentRevision, entry.revision)) {
      if (isStrictlyNewerGeneration(currentRevision, entry.revision)) {
        recordIsolatePushRevision(request.url, currentRevision!)
        if (entry.kind === 'app') {
          keptAppRevision = currentRevision ?? null
          appSuperseded = true
        }
        return
      }
      // Equal generation in the document cache: verify the pointer cache too so a
      // missing, corrupt, or older pointer from a partial push is repaired.
      const pointerState = await readCachedPointerRevision(helper, entry.logicalKey, tags, workEndsAt, ops)
      if (pointerState.status === 'unavailable')
        throw new PluginStateMiss('cache pointer lookup unavailable')
      if (pointerState.status === 'present' && isStrictlyNewerGeneration(pointerState.revision, entry.revision)) {
        // Older cached document paired with a strictly newer cached pointer: recheck under
        // same-isolate delete coordination so a concurrent newer doc write is preserved,
        // and only advance the isolate high-water mark once the stale document is gone.
        const supersedingRevision = pointerState.revision!
        type EqualGenCleanupResult = {
          observedRevision: string
          status: 'already_newer' | 'already_missing' | 'removed' | 'kept' | 'pending' | 'unavailable'
        }
        const cleanupScope = (async (): Promise<EqualGenCleanupResult> => {
          const latestIso = getIsolatePushRevision(request.url)
          if (isStrictlyNewerGeneration(latestIso, entry.revision))
            return { observedRevision: latestIso!, status: 'already_newer' }
          const newerPut = await waitForNewerActivePushPut(request.url, entry.revision, budgetEndsAt)
          if (newerPut === 'newer_landed') {
            const isoAfter = getIsolatePushRevision(request.url)
            return {
              observedRevision: isoAfter && isStrictlyNewerGeneration(isoAfter, entry.revision) ? isoAfter : supersedingRevision,
              status: 'already_newer',
            }
          }
          if (newerPut === 'pending')
            return { observedRevision: supersedingRevision, status: 'unavailable' }
          const recheckStarted = await startOperation(ops, budgetEndsAt, () => helper.lookupResponse(request)).catch(() => null)
          const recheckMs = Math.min(PREWARM_CACHE_LOOKUP_TIMEOUT_MS, budgetEndsAt - Date.now())
          const rechecked = recheckStarted && recheckMs > 0 ? await raceTimeout(recheckStarted.running, recheckMs) : 'timeout'
          if (rechecked === 'timeout') {
            if (recheckStarted)
              void recheckStarted.running.then(response => response?.body?.cancel()).catch(() => undefined)
            return { observedRevision: supersedingRevision, status: 'unavailable' }
          }
          if (rechecked === undefined)
            return { observedRevision: supersedingRevision, status: 'unavailable' }
          if (rechecked === null)
            return { observedRevision: supersedingRevision, status: 'already_missing' }
          const recheckRevision = rechecked.headers.get(PLUGIN_STATE_CACHE.revisionHeader)
          void rechecked.body?.cancel().catch(() => undefined)
          if (isStrictlyNewerGeneration(recheckRevision, entry.revision)) {
            recordIsolatePushRevision(request.url, recheckRevision!)
            return { observedRevision: recheckRevision!, status: 'already_newer' }
          }
          warmed.delete(request.url)
          return {
            observedRevision: supersedingRevision,
            status: await deleteDocOnly(request, budgetEndsAt, hold),
          }
        })()
        registerActivePushDelete(request.url, cleanupScope)
        const { observedRevision, status: evictionStatus } = await cleanupScope
        if (entry.kind === 'app') {
          keptAppRevision = observedRevision
          appSuperseded = true
        }
        if (evictionStatus === 'already_newer')
          return
        if (evictionStatus === 'already_missing' || evictionStatus === 'removed') {
          recordIsolatePushRevision(request.url, observedRevision)
          return
        }
        if (evictionStatus === 'unavailable')
          throw new PluginStateMiss('publication moved during the prewarm; cache lookup unavailable')
        throw new PluginStateMiss(`publication moved during the prewarm${removalSuffix(evictionStatus)}`)
      }
      if (pointerState.status === 'present' && !shouldReplaceCachedGeneration(pointerState.revision, entry.revision)) {
        recordIsolatePushRevision(request.url, currentRevision ?? entry.revision)
        return
      }
      const latestIsolateRevision = getIsolatePushRevision(request.url)
      if (isStrictlyNewerGeneration(latestIsolateRevision, entry.revision)) {
        if (entry.kind === 'app') {
          keptAppRevision = latestIsolateRevision ?? null
          appSuperseded = true
        }
        return
      }
      if (workEndsAt - Date.now() <= 0)
        throw new PluginStateMiss('prewarm budget exhausted')
      const { running: pointerRepairRunning } = await startOperation(ops, workEndsAt, () => putCachedPointer(helper, entry.logicalKey, tags, entry.pointer))
      hold?.(pointerRepairRunning)
      const repairMs = Math.min(PREWARM_CACHE_PUT_TIMEOUT_MS, workEndsAt - Date.now())
      const repairedPointer = repairMs > 0 ? await raceTimeout(pointerRepairRunning, repairMs) : 'timeout'
      if (repairedPointer === 'timeout') {
        const repairLate = pointerRepairRunning.then(async (pointerLanded) => {
          if (!pointerLanded)
            return
          await reconcilePushedEntry(request, entry.logicalKey, entry.revision, Date.now() + PREWARM_LATE_WRITE_CHECK_MS, hold)
        }).catch((lateError: unknown) => {
          cloudlog({ requestId: c.get('requestId'), message: 'plugin state push prewarm late write not reconciled', app_id: pushedApp.app_id, document: layout.path, error: errorMessage(lateError) })
        })
        hold?.(repairLate)
        void backgroundTask(c, repairLate)
        throw new PluginStateMiss('cache write timed out')
      }
      if (!repairedPointer) {
        const removal = await removeEntry(request, entry.logicalKey, budgetEndsAt, hold, entry.revision)
        throw new PluginStateMiss(`cache pointer write failed${removalSuffix(removal)}`)
      }
      const check = await reconcilePushedEntry(request, entry.logicalKey, entry.revision, budgetEndsAt, hold)
      if (check !== 'current')
        throw new PluginStateMiss(`publication moved during the prewarm${removalSuffix(check)}`)
      warmed.add(request.url)
      return
    }
    const latestIsolateRevision = getIsolatePushRevision(request.url)
    if (isStrictlyNewerGeneration(latestIsolateRevision, entry.revision)) {
      if (entry.kind === 'app') {
        keptAppRevision = latestIsolateRevision ?? null
        appSuperseded = true
      }
      return
    }

    await awaitActivePushDeletes(request.url, workEndsAt)

    if (workEndsAt - Date.now() <= 0)
      throw new PluginStateMiss('prewarm budget exhausted')

    // Ensure doc and pointer puts can both start under the remaining op budget.
    if (ops.max - ops.used < 2)
      throw new PluginStateMiss('prewarm operation budget exhausted')

    const { running: docRunning } = await startOperation(ops, workEndsAt, () => helper.putJson(request, { v: entry.value }, layout.ttlSeconds, {
      tags,
      headers: entry.revision ? { [PLUGIN_STATE_CACHE.revisionHeader]: entry.revision } : undefined,
    }))
    const unregisterActivePut = registerActivePushPut(request.url, entry.revision, docRunning)
    void docRunning.then(unregisterActivePut, unregisterActivePut)
    hold?.(docRunning)

    let pointerRunning: Promise<boolean>
    try {
      ({ running: pointerRunning } = await startOperation(ops, workEndsAt, () => putCachedPointer(helper, entry.logicalKey, tags, entry.pointer)))
    }
    catch (error) {
      const docLate = docRunning.then(async (docLanded) => {
        if (!docLanded)
          return
        await reconcilePushedEntry(request, entry.logicalKey, entry.revision, Date.now() + PREWARM_LATE_WRITE_CHECK_MS, hold)
      }).catch((lateError: unknown) => {
        cloudlog({ requestId: c.get('requestId'), message: 'plugin state push prewarm late write not reconciled', app_id: pushedApp.app_id, document: layout.path, error: errorMessage(lateError) })
      })
      hold?.(docLate)
      void backgroundTask(c, docLate)
      throw error
    }

    const reconcileLatePointer = (docCurrent: boolean | Promise<boolean>) => {
      const pointerLate = pointerRunning.then(async (pointerLanded) => {
        if (!pointerLanded)
          return
        const lateEndsAt = Date.now() + PREWARM_LATE_WRITE_CHECK_MS
        if (!(await Promise.resolve(docCurrent))) {
          await removeEntry(request, entry.logicalKey, lateEndsAt, hold, entry.revision)
          return
        }
        await reconcilePushedEntry(request, entry.logicalKey, entry.revision, lateEndsAt, hold)
      }).catch((lateError: unknown) => {
        cloudlog({ requestId: c.get('requestId'), message: 'plugin state push prewarm late write not reconciled', app_id: pushedApp.app_id, document: layout.path, error: errorMessage(lateError) })
      })
      hold?.(pointerLate)
      void backgroundTask(c, pointerLate)
    }

    const putMs = Math.min(PREWARM_CACHE_PUT_TIMEOUT_MS, workEndsAt - Date.now())
    const [docStored, pointerStored] = await Promise.all([
      putMs > 0 ? raceTimeout(docRunning, putMs) : Promise.resolve<'timeout'>('timeout'),
      putMs > 0 ? raceTimeout(pointerRunning, putMs) : Promise.resolve<'timeout'>('timeout'),
    ])
    if (docStored === 'timeout') {
      const docLate = docRunning.then(async (docLanded): Promise<boolean> => {
        if (!docLanded)
          return false
        const check = await reconcilePushedEntry(request, entry.logicalKey, entry.revision, Date.now() + PREWARM_LATE_WRITE_CHECK_MS, hold)
        return check === 'current'
      })
      const loggedDocLate = docLate.catch((lateError: unknown) => {
        cloudlog({ requestId: c.get('requestId'), message: 'plugin state push prewarm late write not reconciled', app_id: pushedApp.app_id, document: layout.path, error: errorMessage(lateError) })
        return false
      })
      hold?.(loggedDocLate)
      void backgroundTask(c, loggedDocLate)

      const trackIndependentPointer = (pointerLandedPromise: Promise<boolean>) => {
        // Reconcile the pointer against R2 as soon as it lands instead of waiting on a stalled document write.
        const pointerCheck = pointerLandedPromise.then(async (pointerLanded) => {
          if (!pointerLanded)
            return 'skipped' as const
          return reconcilePointerOnly(request, entry.logicalKey, entry.revision, Date.now() + PREWARM_LATE_WRITE_CHECK_MS, hold)
        }).catch((lateError: unknown) => {
          cloudlog({ requestId: c.get('requestId'), message: 'plugin state push prewarm late write not reconciled', app_id: pushedApp.app_id, document: layout.path, error: errorMessage(lateError) })
          return 'kept' as const
        })
        const pointerCleanup = Promise.all([loggedDocLate, pointerCheck]).then(async ([docCurrent, pointerStatus]) => {
          if (!docCurrent && pointerStatus === 'current')
            await removeEntry(request, entry.logicalKey, Date.now() + PREWARM_LATE_WRITE_CHECK_MS, hold, entry.revision)
        }).catch(() => undefined)
        hold?.(pointerCheck)
        hold?.(pointerCleanup)
        void backgroundTask(c, pointerCheck)
        void backgroundTask(c, pointerCleanup)
      }

      if (pointerStored === 'timeout')
        trackIndependentPointer(pointerRunning)
      else if (pointerStored === true)
        trackIndependentPointer(Promise.resolve(true))
      throw new PluginStateMiss('cache write timed out')
    }
    if (!docStored) {
      if (pointerStored === true)
        await removeEntry(request, entry.logicalKey, budgetEndsAt, hold, entry.revision)
      else if (pointerStored === 'timeout')
        reconcileLatePointer(false)
      throw new PluginStateMiss('cache write failed')
    }

    const reconcileAfterDocPut = (async () => {
      try {
        const entryCheck = await reconcilePushedEntry(request, entry.logicalKey, entry.revision, budgetEndsAt, hold)
        return { ok: true as const, check: entryCheck }
      }
      catch (error) {
        return { ok: false as const, error }
      }
    })()
    if (pointerStored === 'timeout')
      reconcileLatePointer(reconcileAfterDocPut.then(result => result.ok && result.check === 'current'))
    const reconciled = await reconcileAfterDocPut
    if (!reconciled.ok)
      throw reconciled.error
    const check = reconciled.check
    if (pointerStored === 'timeout')
      throw new PluginStateMiss('cache write timed out')
    if (pointerStored === false) {
      const removal = check === 'current'
        ? await removeEntry(request, entry.logicalKey, budgetEndsAt, hold, entry.revision)
        : check
      throw new PluginStateMiss(`cache pointer write failed${removalSuffix(removal)}`)
    }
    if (check !== 'current')
      throw new PluginStateMiss(`publication moved during the prewarm${removalSuffix(check)}`)
    warmed.add(request.url)
  }

  try {
    const appEntry = pushedApp.entries.find(entry => entry.kind === 'app')
    const otherEntries = pushedApp.entries.filter(entry => entry !== appEntry)
    if (appEntry)
      await writeEntry(appEntry)
    const results = await Promise.allSettled(otherEntries.map(entry => entry.kind === 'manifest'
      ? withManifestSlot(ops, workEndsAt, hold => writeEntry(entry, hold))
      : writeEntry(entry)))
    const failed = results.find(result => result.status === 'rejected')
    if (failed)
      return { app_id: pushedApp.app_id, revision: keptAppRevision, cached: warmed.size, error: errorMessage(failed.reason) }
    return {
      app_id: pushedApp.app_id,
      revision: keptAppRevision,
      cached: warmed.size,
      skipped: !appSuperseded && appEntry && appEntry.value === null ? 'unpublished' : undefined,
    }
  }
  catch (error) {
    return { app_id: pushedApp.app_id, revision: appSuperseded ? keptAppRevision : null, cached: warmed.size, error: errorMessage(error) }
  }
}

/**
 * Run `run` over `items` with at most `limit` in flight, keeping the input
 * order in the results; the next item starts as soon as one finishes.
 */
const TRACE_URL = 'https://cloudflare.com/cdn-cgi/trace'
const TRACE_TIMEOUT_MS = 1000

/**
 * The data center this invocation runs in, or null when unknown. request.cf.colo
 * names where the call entered Cloudflare, not where a placed worker runs, and a
 * placed worker cannot see its own cf-placement. A subrequest leaves from the
 * data center the worker runs in, and Cloudflare's trace names it. Uses one
 * connection: the prewarm itself holds at most PREWARM_CONNECTIONS of six.
 */
export async function executionColo(): Promise<string | null> {
  try {
    const response = await fetch(TRACE_URL, { signal: AbortSignal.timeout(TRACE_TIMEOUT_MS) })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      return null
    }
    return /^colo=([A-Z]{3})$/m.exec(await response.text())?.[1] ?? null
  }
  catch {
    return null
  }
}

export function mapWithConcurrency<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length })
  let next = 0
  const worker = (): Promise<void> => {
    if (next >= items.length)
      return Promise.resolve()
    const index = next++
    return run(items[index]).then((result) => {
      results[index] = result
    }).then(worker)
  }
  return Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker)).then(() => results)
}

async function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> {
  if (ms <= 0)
    return 'timeout'
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ms)
    })])
  }
  finally {
    clearTimeout(timer)
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'prewarm failed'
}
