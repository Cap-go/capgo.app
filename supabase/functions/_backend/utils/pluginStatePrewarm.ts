// Fans a plugin state prewarm out to every regional plugin worker. Each one
// runs in a single data center (placement hint), so one call per regional
// hostname warms the cache that region's devices read. The hostname matters:
// cache keys include it, and the snippet sends devices to these hostnames.
// See plugin_runtime/utils/pluginStatePrewarm.ts.

import type { KVNamespace, R2Bucket, R2ObjectBody } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { PluginStatePointer } from '../plugin_runtime/utils/pluginStateFormat.ts'
import type { PushedPluginStateEntry, PushedPluginStateKind } from '../plugin_runtime/utils/pluginStatePushPrewarm.ts'
import type { PluginRegion } from './pluginRegionTargets.ts'
import { getRuntimeKey } from 'hono/adapter'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from '../plugin_runtime/utils/pluginStateFormat.ts'
import { PREWARM_CALL_TIMEOUT_MS, PREWARM_MAX_APPS } from '../plugin_runtime/utils/pluginStatePrewarmLimits.ts'
import { gzipBytesBounded, isUriEncodable, MAX_PUSH_PREWARM_BYTES, MAX_PUSH_PREWARM_COMPRESSED_BYTES, PayloadTooLargeError, prewarmBundles, PUSH_PREWARM_MAX_VERSION_NAME_LENGTH } from '../plugin_runtime/utils/pluginStatePushPrewarm.ts'
import { parsePluginStateApp, parsePluginStateManifestStorage, parsePluginStatePointer, parsePluginStateVersion } from '../plugin_runtime/utils/pluginStateValidation.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getConfiguredPluginRegions, PLUGIN_REGIONS } from './pluginRegionTargets.ts'
import { backgroundTask, existInEnv, getEnv } from './utils.ts'

/**
 * Prewarm calls in flight per invocation. Workers allow 6 simultaneous open
 * connections per invocation, and the purge drain that schedules prewarms
 * also holds its database socket and sends Cloudflare purge calls: prewarm
 * takes half, so a call never queues behind the drain after its timeout started.
 */
export const PREWARM_CONNECTIONS = 3
/** Cap EU assembly reads below PREWARM_CONNECTIONS so hung assembly reads cannot starve regional sends. */
export const PUSH_ASSEMBLY_MAX_CONNECTIONS = Math.max(1, PREWARM_CONNECTIONS - 1)

class PrewarmSlotTimeoutError extends Error {
  constructor() {
    super('prewarm budget exhausted')
    this.name = 'PrewarmSlotTimeoutError'
  }
}

interface PrewarmSlotWaiter {
  assembly: boolean
  admit: () => boolean
}

interface PrewarmSlots {
  open: number
  assemblyOpen: number
  /** Each waiter returns true to accept a handoff or false when already expired. */
  waiting: PrewarmSlotWaiter[]
}

/**
 * Slots per invocation (keyed by its request): overlapping runs of one drain
 * share them, and an invocation that is cancelled cannot hold slots another
 * invocation waits for. A call's timeout only starts once it holds a slot.
 */
const prewarmSlots = new WeakMap<object, PrewarmSlots>()
const regionSendChainsByRequest = new WeakMap<object, Map<string, Promise<unknown>>>()

interface PushInflightBudget {
  bytes: number
  releaseWaiters: (() => void)[]
}

const pushInflightByRequest = new WeakMap<object, PushInflightBudget>()

function pushInflightBudget(c: Context): PushInflightBudget {
  let budget = pushInflightByRequest.get(c.req.raw)
  if (!budget) {
    budget = { bytes: 0, releaseWaiters: [] }
    pushInflightByRequest.set(c.req.raw, budget)
  }
  return budget
}

/** Observes shared push compressed-byte reservations for one purge invocation (tests). */
export function pushInflightBytesForTests(c: Context): number {
  return pushInflightBudget(c).bytes
}

function releasePrewarmSlot(slots: PrewarmSlots, wasAssembly: boolean) {
  slots.open--
  if (wasAssembly)
    slots.assemblyOpen--
  for (let i = 0; i < slots.waiting.length; i++) {
    const waiter = slots.waiting[i]!
    if (waiter.assembly && slots.assemblyOpen >= PUSH_ASSEMBLY_MAX_CONNECTIONS)
      continue
    slots.waiting.splice(i, 1)
    i--
    if (waiter.admit()) {
      slots.open++
      if (waiter.assembly)
        slots.assemblyOpen++
      return
    }
  }
}

async function acquirePrewarmSlot(c: Context, deadlineMs?: number, assembly = false): Promise<() => void> {
  const key = c.req.raw
  let slots = prewarmSlots.get(key)
  if (!slots) {
    slots = { open: 0, assemblyOpen: 0, waiting: [] }
    prewarmSlots.set(key, slots)
  }
  if (deadlineMs !== undefined && Date.now() >= deadlineMs)
    throw new PrewarmSlotTimeoutError()
  if (slots.open < PREWARM_CONNECTIONS && (!assembly || slots.assemblyOpen < PUSH_ASSEMBLY_MAX_CONNECTIONS)) {
    slots.open++
    if (assembly)
      slots.assemblyOpen++
  }
  else {
    const admitted = await new Promise<boolean>((resolve) => {
      const wait = deadlineMs === undefined ? null : deadlineMs - Date.now()
      if (wait !== null && wait <= 0) {
        resolve(false)
        return
      }
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const waiter: PrewarmSlotWaiter = {
        assembly,
        admit: () => {
          if (settled)
            return false
          settled = true
          if (timer !== undefined)
            clearTimeout(timer)
          const ok = deadlineMs === undefined || Date.now() < deadlineMs
          resolve(ok)
          return ok
        },
      }
      if (wait !== null) {
        timer = setTimeout(() => {
          settled = true
          const index = slots!.waiting.indexOf(waiter)
          if (index >= 0)
            slots!.waiting.splice(index, 1)
          resolve(false)
        }, wait)
      }
      slots!.waiting.push(waiter)
    })
    if (!admitted)
      throw new PrewarmSlotTimeoutError()
  }
  let released = false
  return () => {
    if (released)
      return
    released = true
    // Hand the slot straight to the next eligible waiting call still within its deadline, or free it.
    releasePrewarmSlot(slots!, assembly)
  }
}

async function withPrewarmConnection<T>(c: Context, run: () => Promise<T>, deadlineMs?: number): Promise<T> {
  const release = await acquirePrewarmSlot(c, deadlineMs)
  try {
    return await run()
  }
  finally {
    release()
  }
}
/** Stay inside the 30 s waitUntil window that runs the background prewarm. */
const PREWARM_TOTAL_BUDGET_MS = 20_000
/** Let the zone purge reach every data center before refilling it. */
export const PREWARM_AFTER_PURGE_DELAY_MS = 1000
/** EU push assembly runs in WEUR during the post-purge delay before dispatching regions. */
const PUSH_ASSEMBLY_BUDGET_MS = 4000
const PUSH_READ_TIMEOUT_MS = 1500
const PUSH_WRAPPER_OVERHEAD_BYTES = 16
const utf8Encoder = new TextEncoder()

/**
 * True when the placement shows the regional call was moved to the worker's
 * placement data center (`remote-XXX`). `local-XXX` means it ran where the call
 * arrived, and no value means neither Cloudflare nor the worker could tell:
 * either way the cache it warmed may not be the one its devices read.
 */
export function isPinnedPlacement(placement: string | null) {
  return typeof placement === 'string' && placement.startsWith('remote-')
}

function isColo(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value)
}

/**
 * The placement a regional worker measured, in cf-placement form: `remote-XXX`
 * when it ran in XXX (its trace) but the call entered Cloudflare elsewhere
 * (request.cf.colo), `local-XXX` when both match, null when either is unknown.
 * Cloudflare does not always send cf-placement (Japan answered without it on
 * some paths) and documents the header as one it may remove.
 */
export function measuredPlacement(enteredAt: unknown, ranIn: unknown): string | null {
  if (!isColo(enteredAt) || !isColo(ranIn))
    return null
  return `${ranIn === enteredAt ? 'local' : 'remote'}-${ranIn}`
}

export interface RegionPrewarmResult {
  region: string
  status: number | null
  placement: string | null
  results: { app_id: string, revision: string | null, cached: number, skipped?: string, error?: string }[]
  error: string | null
}

/**
 * Regional plugin workers to warm. Production defaults to the known regions;
 * other environments only warm explicitly configured targets, so local and CI
 * runs do not call production hostnames by default. Invalid configured
 * targets disable the prewarm instead of failing the purge drain.
 */
export function pluginStatePrewarmTargets(c: Context): PluginRegion[] {
  if (existInEnv(c, 'PLUGIN_REGION_TARGETS')) {
    try {
      return getConfiguredPluginRegions(c)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state prewarm skipped: invalid PLUGIN_REGION_TARGETS', error: serializeError(error) })
      return []
    }
  }
  return getEnv(c, 'ENV_NAME').endsWith('-prod') ? PLUGIN_REGIONS : []
}

interface PreparedPrewarmBatch {
  isPush: boolean
  appIds: string[]
  headers: Record<string, string>
  body: string | Uint8Array
}

interface SerializedPushApp {
  appId: string
  json: string
  bytes: number
}

function discardR2Object(object: R2ObjectBody | null) {
  void object?.body?.cancel().catch(() => undefined)
}

function createManifestLimiter(limit = 1) {
  let open = 0
  const waiting: (() => void)[] = []
  return async function withSlot<T>(run: () => Promise<T>): Promise<T> {
    if (open < limit)
      open++
    else
      await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await run()
    }
    finally {
      const next = waiting.shift()
      if (next)
        next()
      else
        open--
    }
  }
}

async function readWithTimeout<T>(
  c: Context,
  read: () => Promise<T>,
  what: string,
  budgetEndsAt: number,
  dispose?: (abandoned: T) => void,
): Promise<T> {
  if (budgetEndsAt - Date.now() <= 0)
    throw new Error('push prewarm assembly budget exhausted')
  const release = await acquirePrewarmSlot(c, budgetEndsAt, true)
  const remaining = Math.min(PUSH_READ_TIMEOUT_MS, budgetEndsAt - Date.now())
  if (remaining <= 0) {
    release()
    throw new Error('push prewarm assembly budget exhausted')
  }
  let timedOut = false
  const running = Promise.resolve().then(read)
  // Keep the slot occupied until the underlying R2/KV read actually settles so timed-out
  // reads cannot let new callers exceed PREWARM_CONNECTIONS in flight.
  void running.then(
    (value) => {
      try {
        if (timedOut)
          dispose?.(value)
      }
      finally {
        release()
      }
    },
    () => {
      release()
    },
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    running,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(new Error(`${what} timed out`))
      }, remaining)
    }),
  ]).finally(() => clearTimeout(timer))
}

async function readPointerObject(c: Context, pointers: R2Bucket, logicalKey: string, budgetEndsAt: number): Promise<PluginStatePointer | null> {
  const object = await readWithTimeout(c, () => pointers.get(logicalKey), 'publication index', budgetEndsAt, discardR2Object)
  if (!object)
    return null
  try {
    return parsePluginStatePointer(await readWithTimeout(c, () => object.json<unknown>(), 'publication index body', budgetEndsAt))
  }
  catch (error) {
    discardR2Object(object)
    throw error
  }
}

async function readPushEntry<T>(
  c: Context,
  store: KVNamespace,
  pointers: R2Bucket,
  spec: { kind: PushedPluginStateKind, params: Record<string, string>, logicalKey: string, parse: (raw: unknown) => T },
  budgetEndsAt: number,
): Promise<{ entry: PushedPluginStateEntry, parsed: T | null }> {
  const pointer = await readPointerObject(c, pointers, spec.logicalKey, budgetEndsAt)
  if (!pointer) {
    return {
      entry: { kind: spec.kind, params: spec.params, logicalKey: spec.logicalKey, pointer: null, revision: null, value: null },
      parsed: null,
    }
  }
  if (pointer.kvKey === null) {
    return {
      entry: { kind: spec.kind, params: spec.params, logicalKey: spec.logicalKey, pointer, revision: pointer.generation, value: null },
      parsed: null,
    }
  }
  if (pointer.kvKey !== await pluginStateImmutableKey(spec.logicalKey, pointer.generation))
    throw new Error('publication pointer identity mismatch')
  const kvKey = pointer.kvKey
  const raw = await readWithTimeout(c, () => store.get<unknown>(kvKey, { type: 'json', cacheTtl: 30 }), 'published value', budgetEndsAt)
  if (raw === null)
    throw new Error('published value not propagated')
  const parsed = spec.parse(raw)
  return {
    entry: { kind: spec.kind, params: spec.params, logicalKey: spec.logicalKey, pointer, revision: pointer.generation, value: parsed },
    parsed,
  }
}

/**
 * Assemble and immediately serialize one app's entries so parsed documents are
 * eligible for GC before reading the next manifest (one manifest at a time),
 * aborting as soon as the serialized app exceeds `maxAppBytes`.
 */
async function assemblePushedAppSerialized(
  c: Context,
  store: KVNamespace,
  pointers: R2Bucket,
  appId: string,
  budgetEndsAt: number,
  maxAppBytes: number,
  withManifestSlot: <T>(run: () => Promise<T>) => Promise<T>,
): Promise<SerializedPushApp> {
  const appHeader = await (async () => {
    const appLogicalKey = await pluginStateAppKey(appId)
    const appResult = await readPushEntry(c, store, pointers, {
      kind: 'app',
      params: { app_id: appId },
      logicalKey: appLogicalKey,
      parse: parsePluginStateApp,
    }, budgetEndsAt)
    if (appResult.parsed && appResult.parsed.app_id !== appId)
      throw new Error('app state identity mismatch')
    const appEntryJson = JSON.stringify(appResult.entry)
    const appPrefix = `{"app_id":${JSON.stringify(appId)},"revision":${JSON.stringify(appResult.entry.revision)},"entries":[`
    if (!appResult.parsed || !appResult.parsed.exists) {
      return {
        appPrefix,
        appEntryJson,
        exists: false as const,
        bundles: [] as { id: number, name: string }[],
        manifestIds: new Set<number>(),
      }
    }
    return {
      appPrefix,
      appEntryJson,
      exists: true as const,
      bundles: prewarmBundles(appResult.parsed),
      manifestIds: new Set(appResult.parsed.manifest_ids ?? []),
    }
  })()

  let appBytes = utf8Encoder.encode(appHeader.appPrefix).byteLength
    + utf8Encoder.encode(appHeader.appEntryJson).byteLength
    + 2 // ']}'
  if (appBytes > maxAppBytes)
    throw new PayloadTooLargeError('Prewarm payload exceeds size limit')

  if (!appHeader.exists) {
    return {
      appId,
      json: `${appHeader.appPrefix}${appHeader.appEntryJson}]}`,
      bytes: appBytes,
    }
  }

  for (const bundle of appHeader.bundles) {
    if (bundle.name.length === 0 || bundle.name.length > PUSH_PREWARM_MAX_VERSION_NAME_LENGTH || !isUriEncodable(bundle.name))
      throw new Error('push prewarm version name unsupported')
  }

  const entryJsons: string[] = [appHeader.appEntryJson]
  const versionJsons = await Promise.all(appHeader.bundles.map(bundle =>
    pluginStateVersionKey(appId, bundle.name).then(logicalKey => readPushEntry(c, store, pointers, {
      kind: 'version',
      params: { app_id: appId, name: bundle.name },
      logicalKey,
      parse: parsePluginStateVersion,
    }, budgetEndsAt).then(res => JSON.stringify(res.entry))),
  ))
  for (const versionJson of versionJsons) {
    const addedBytes = 1 + utf8Encoder.encode(versionJson).byteLength
    if (appBytes + addedBytes > maxAppBytes)
      throw new PayloadTooLargeError('Prewarm payload exceeds size limit')
    appBytes += addedBytes
    entryJsons.push(versionJson)
  }

  // Load manifests sequentially under the single-manifest slot and abort before exceeding maxAppBytes.
  for (const bundle of appHeader.bundles) {
    if (!appHeader.manifestIds.has(bundle.id))
      continue
    if (appBytes >= maxAppBytes)
      throw new PayloadTooLargeError('Prewarm payload exceeds size limit')
    const manifestJson = await withManifestSlot(async () => {
      const res = await readPushEntry(c, store, pointers, {
        kind: 'manifest',
        params: { app_id: appId, version_id: String(bundle.id) },
        logicalKey: pluginStateManifestKey(bundle.id),
        parse: parsePluginStateManifestStorage,
      }, budgetEndsAt)
      if (res.parsed && (res.parsed.app_id !== appId || String(res.parsed.version_id) !== String(bundle.id)))
        throw new Error('manifest identity mismatch')
      return JSON.stringify(res.entry)
    })
    const addedBytes = 1 + utf8Encoder.encode(manifestJson).byteLength
    if (appBytes + addedBytes > maxAppBytes)
      throw new PayloadTooLargeError('Prewarm payload exceeds size limit')
    appBytes += addedBytes
    entryJsons.push(manifestJson)
  }

  return {
    appId,
    json: `${appHeader.appPrefix}${entryJsons.join(',')}]}`,
    bytes: appBytes,
  }
}

function legacyPullBatch(appIds: string[]): PreparedPrewarmBatch {
  return {
    isPush: false,
    appIds,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app_ids: appIds }),
  }
}

async function encodePushGroup(items: SerializedPushApp[], fallbackAppIds: string[]): Promise<PreparedPrewarmBatch[]> {
  const rawJson = `{"push":[${items.map(item => item.json).join(',')}]}`
  const appIds = items.map(item => item.appId)
  if (typeof CompressionStream === 'undefined') {
    return [{ isPush: true, appIds, headers: { 'content-type': 'application/json' }, body: rawJson }]
  }
  try {
    const compressed = await gzipBytesBounded(utf8Encoder.encode(rawJson), MAX_PUSH_PREWARM_COMPRESSED_BYTES)
    return [{ isPush: true, appIds, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: compressed }]
  }
  catch (error) {
    if (error instanceof PayloadTooLargeError) {
      if (items.length > 1) {
        const mid = Math.floor(items.length / 2)
        return [...await encodePushGroup(items.slice(0, mid), fallbackAppIds), ...await encodePushGroup(items.slice(mid), fallbackAppIds)]
      }
      fallbackAppIds.push(items[0].appId)
      return []
    }
    return [{ isPush: true, appIds, headers: { 'content-type': 'application/json' }, body: rawJson }]
  }
}

async function sendPrewarmRequest(region: PluginRegion, secret: string, batch: PreparedPrewarmBatch): Promise<RegionPrewarmResult> {
  const base = { region: region.name, status: null, placement: null, results: [] }
  try {
    const response = await fetch(`${new URL(region.url).origin}/plugin_state/prewarm`, {
      method: 'POST',
      headers: { apisecret: secret, ...batch.headers },
      body: batch.body as BodyInit,
      signal: AbortSignal.timeout(PREWARM_CALL_TIMEOUT_MS),
      // Never follow a redirect: it would carry the API secret to another origin.
      redirect: 'manual',
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      return { ...base, status: response.status, error: 'http_error' }
    }
    const body = await response.json() as { colo?: unknown, ran_in?: unknown, results?: RegionPrewarmResult['results'] }
    // Cloudflare's cf-placement first, else what the worker measured. Without
    // either the region is not known to be pinned, and its prewarm may miss device caches.
    const placement = response.headers.get('cf-placement') ?? measuredPlacement(body.colo, body.ran_in)
    const results = Array.isArray(body.results) ? body.results : []
    // A 2xx answer must account for every requested app: a missing one did not prewarm.
    const answered = new Set(results.map(result => result.app_id))
    const missing = batch.appIds.filter(appId => !answered.has(appId)).map(app_id => ({ app_id, revision: null, cached: 0, error: 'missing_result' }))
    return { ...base, status: response.status, placement, results: [...results, ...missing], error: null }
  }
  catch (error) {
    return { ...base, error: error instanceof Error ? error.message : 'prewarm failed' }
  }
}

async function prewarmRegion(region: PluginRegion, secret: string, batch: PreparedPrewarmBatch, lastStart: number): Promise<RegionPrewarmResult> {
  const result = await sendPrewarmRequest(region, secret, batch)
  if (batch.isPush && (result.status === 400 || result.status === 413) && Date.now() <= lastStart)
    return sendPrewarmRequest(region, secret, legacyPullBatch(batch.appIds))
  return result
}

/** Thrown when regions are configured but the API secret the regional route requires is not. */
export class PrewarmNotConfigured extends Error {
  constructor() {
    super('plugin state prewarm needs API_SECRET to call the regional workers')
    this.name = 'PrewarmNotConfigured'
  }
}

const PUSH_MAX_INFLIGHT_BYTES = MAX_PUSH_PREWARM_COMPRESSED_BYTES * 2

async function runPrewarmPluginStateRegions(c: Context, appIds: string[], delayMs: number): Promise<RegionPrewarmResult[]> {
  const targets = pluginStatePrewarmTargets(c)
  const unique = [...new Set(appIds)]
  if (!targets.length || !unique.length)
    return []
  const secret = getEnv(c, 'API_SECRET')
  if (!secret)
    throw new PrewarmNotConfigured()

  const runStartedAt = Date.now()
  const waitMs = Math.max(0, delayMs)
  const lastStart = runStartedAt + waitMs + PREWARM_TOTAL_BUDGET_MS - PREWARM_CALL_TIMEOUT_MS
  let delayPending: Promise<void> | null = waitMs > 0
    ? new Promise<void>(resolve => setTimeout(resolve, waitMs))
    : null
  const awaitDelayOnce = async () => {
    if (delayPending) {
      await delayPending
      delayPending = null
    }
  }

  let regionSendChains = targets.length > 1 ? regionSendChainsByRequest.get(c.req.raw) : null
  if (targets.length > 1 && !regionSendChains) {
    regionSendChains = new Map(targets.map(region => [region.name, Promise.resolve() as Promise<unknown>]))
    regionSendChainsByRequest.set(c.req.raw, regionSendChains)
  }
  const sendToTargets = (batch: PreparedPrewarmBatch): Promise<RegionPrewarmResult[]> =>
    Promise.all(targets.map((region) => {
      const dispatch = () => withPrewarmConnection(
        c,
        async (): Promise<RegionPrewarmResult> => Date.now() <= lastStart
          ? prewarmRegion(region, secret, batch, lastStart)
          : { region: region.name, status: null, placement: null, results: [], error: 'budget_exhausted' },
        lastStart,
      ).catch((error) => {
        if (error instanceof PrewarmSlotTimeoutError)
          return { region: region.name, status: null, placement: null, results: [], error: 'budget_exhausted' }
        throw error
      })
      if (!regionSendChains)
        return dispatch()
      const afterPrevious = regionSendChains.get(region.name) ?? Promise.resolve()
      const send = afterPrevious.catch(() => undefined).then(dispatch)
      regionSendChains.set(region.name, send.then(() => undefined, () => undefined))
      return send
    }))

  const env = c.env as { PLUGIN_STATE?: KVNamespace, PLUGIN_STATE_POINTERS?: R2Bucket } | undefined
  const store = env?.PLUGIN_STATE
  const pointers = env?.PLUGIN_STATE_POINTERS
  if (!store || !pointers) {
    await awaitDelayOnce()
    const legacyBatches: PreparedPrewarmBatch[] = []
    for (let i = 0; i < unique.length; i += PREWARM_MAX_APPS)
      legacyBatches.push(legacyPullBatch(unique.slice(i, i + PREWARM_MAX_APPS)))
    const grouped = await Promise.all(legacyBatches.map(sendToTargets))
    return grouped.flat()
  }

  const assemblyEndsAt = Math.min(runStartedAt + PUSH_ASSEMBLY_BUDGET_MS, lastStart)
  const maxAppBytes = MAX_PUSH_PREWARM_BYTES - PUSH_WRAPPER_OVERHEAD_BYTES
  const withManifestSlot = createManifestLimiter(1)
  const fallbackAppIds: string[] = []
  const pendingSends: Promise<RegionPrewarmResult[]>[] = []
  const inflight = pushInflightBudget(c)
  let currentGroup: SerializedPushApp[] = []
  let currentBytes = PUSH_WRAPPER_OVERHEAD_BYTES

  const reserveInflightBytes = async (batchBytes: number, deadlineMs: number): Promise<boolean> => {
    let waited = false
    while (inflight.bytes > 0 && inflight.bytes + batchBytes > PUSH_MAX_INFLIGHT_BYTES) {
      const remaining = deadlineMs - Date.now()
      if (remaining <= 0)
        return false
      waited = true
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          const index = inflight.releaseWaiters.indexOf(wake)
          if (index >= 0)
            inflight.releaseWaiters.splice(index, 1)
          resolve()
        }, remaining)
        inflight.releaseWaiters.push(wake)
      })
    }
    if (waited && Date.now() >= deadlineMs)
      return false
    // Check and reserve synchronously with no intervening await so waking multiple
    // waiters on the same release cannot over-admit past PUSH_MAX_INFLIGHT_BYTES.
    inflight.bytes += batchBytes
    return true
  }

  const enqueuePushBatch = async (batch: PreparedPrewarmBatch): Promise<void> => {
    const batchBytes = typeof batch.body === 'string'
      ? utf8Encoder.encode(batch.body).byteLength
      : batch.body.byteLength
    if (batchBytes > PUSH_MAX_INFLIGHT_BYTES) {
      fallbackAppIds.push(...batch.appIds)
      return
    }
    const waitDeadline = Math.min(assemblyEndsAt, lastStart)
    if (!await reserveInflightBytes(batchBytes, waitDeadline)) {
      fallbackAppIds.push(...batch.appIds)
      return
    }
    let released = false
    const release = () => {
      if (released)
        return
      released = true
      inflight.bytes = Math.max(0, inflight.bytes - batchBytes)
      for (const wake of inflight.releaseWaiters.splice(0))
        wake()
    }
    try {
      const sendPromise = delayPending
        ? (async () => {
            await awaitDelayOnce()
            return sendToTargets(batch)
          })()
        : sendToTargets(batch)
      pendingSends.push(sendPromise.finally(release))
    }
    catch (error) {
      release()
      throw error
    }
  }

  const flushPushGroup = async () => {
    if (!currentGroup.length)
      return
    const group = currentGroup
    currentGroup = []
    currentBytes = PUSH_WRAPPER_OVERHEAD_BYTES
    const batches = await encodePushGroup(group, fallbackAppIds)
    for (const batch of batches)
      await enqueuePushBatch(batch)
  }

  for (const appId of unique) {
    if (Date.now() >= assemblyEndsAt || Date.now() > lastStart) {
      fallbackAppIds.push(appId)
      continue
    }
    let assembled: SerializedPushApp
    try {
      assembled = await assemblePushedAppSerialized(c, store, pointers, appId, assemblyEndsAt, maxAppBytes, withManifestSlot)
    }
    catch {
      fallbackAppIds.push(appId)
      continue
    }
    const addedBytes = assembled.bytes + (currentGroup.length > 0 ? 1 : 0)
    if (currentGroup.length > 0 && (currentGroup.length >= PREWARM_MAX_APPS || currentBytes + addedBytes > MAX_PUSH_PREWARM_BYTES))
      await flushPushGroup()
    currentGroup.push(assembled)
    currentBytes += assembled.bytes + (currentGroup.length > 1 ? 1 : 0)
    if (currentGroup.length >= PREWARM_MAX_APPS || currentBytes >= MAX_PUSH_PREWARM_BYTES)
      await flushPushGroup()
  }
  await flushPushGroup()

  if (fallbackAppIds.length) {
    for (let i = 0; i < fallbackAppIds.length; i += PREWARM_MAX_APPS) {
      const batch = legacyPullBatch(fallbackAppIds.slice(i, i + PREWARM_MAX_APPS))
      pendingSends.push((async () => {
        await awaitDelayOnce()
        return sendToTargets(batch)
      })())
    }
  }

  return (await Promise.all(pendingSends)).flat()
}

/**
 * Warm the given apps in every region; returns one entry per batch and region,
 * in that order. Calls run through a pool sized to the connection limit, and a
 * call that could not finish inside the total budget is reported, not sent.
 */
export async function prewarmPluginStateRegions(c: Context, appIds: string[]): Promise<RegionPrewarmResult[]> {
  return runPrewarmPluginStateRegions(c, appIds, 0)
}

/** `region:error`, plus `:status` when the region answered (401 vs 5xx). */
function regionFailure(region: RegionPrewarmResult) {
  const status = region.status === null ? '' : `:${region.status}`
  return `${region.region}:${region.error}${status}`
}

/** Route of the API worker that runs a forwarded prewarm (triggers/updates_cache_purge.ts). */
const PREWARM_FORWARD_PATH = '/triggers/updates_cache_purge/prewarm'
const PREWARM_FORWARD_TIMEOUT_MS = 5000

/**
 * Where a runtime without regions hands its prewarm. The database wakes the
 * purge drain at SUPABASE_URL, so in production it mostly runs as a Supabase
 * function, which has no ENV_NAME and so no regions: it forwards the apps to
 * the Cloudflare API worker (CLOUDFLARE_FUNCTION_URL), which prewarms with its
 * own environment. Cloudflare workers never forward (their ENV_NAME decides),
 * nor does a runtime with explicit PLUGIN_REGION_TARGETS, even invalid ones.
 */
export function pluginStatePrewarmForwardUrl(c: Context) {
  if (getRuntimeKey() === 'workerd' || existInEnv(c, 'PLUGIN_REGION_TARGETS'))
    return null
  const base = getEnv(c, 'CLOUDFLARE_FUNCTION_URL')
  return base ? `${base.replace(/\/$/, '')}${PREWARM_FORWARD_PATH}` : null
}

async function forwardPluginStatePrewarm(c: Context, url: string, appIds: string[]) {
  const secret = getEnv(c, 'API_SECRET')
  if (!secret) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state prewarm forward failed', error: 'API_SECRET is not set' })
    return
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'apisecret': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ app_ids: appIds }),
      signal: AbortSignal.timeout(PREWARM_FORWARD_TIMEOUT_MS),
      // Never follow a redirect: it would carry the API secret to another origin.
      redirect: 'manual',
    })
    void response.body?.cancel().catch(() => undefined)
    if (response.ok)
      cloudlog({ requestId: c.get('requestId'), message: 'plugin state prewarm forwarded', apps: appIds.length })
    else
      cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state prewarm forward failed', status: response.status })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state prewarm forward failed', error: serializeError(error) })
  }
}

/**
 * Background prewarm after a successful plugin state purge. Never delays or
 * fails the purge drain; outcomes are only logged. A runtime without regions
 * forwards the apps to the API worker, unless `forward` is false (the API
 * worker's route for forwarded prewarms), so a prewarm is forwarded at most once.
 */
export function schedulePluginStatePrewarm(c: Context, appIds: string[], delayMs = PREWARM_AFTER_PURGE_DELAY_MS, forward = true) {
  if (!appIds.length)
    return
  if (!pluginStatePrewarmTargets(c).length) {
    const url = forward ? pluginStatePrewarmForwardUrl(c) : null
    if (url)
      void backgroundTask(c, forwardPluginStatePrewarm(c, url, [...new Set(appIds)]))
    return
  }
  const run = runPrewarmPluginStateRegions(c, appIds, delayMs)
    .then((regions) => {
      // A region call can succeed while some of its apps failed or ran out of budget.
      const failed = regions.flatMap(region => region.error !== null
        ? [regionFailure(region)]
        : region.results.filter(app => app.error || app.skipped === 'budget').map(app => `${region.region}:${app.app_id}:${app.error ?? app.skipped}`))
      // Answered without a remote-XXX cf-placement (local-XXX or none): it warmed
      // a data center that may not be the one its devices read.
      const unplaced = [...new Set(regions.filter(region => region.error === null && !isPinnedPlacement(region.placement)).map(region => region.region))]
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin state prewarmed',
        apps: new Set(appIds).size,
        regions: regions.length,
        failed: failed.slice(0, 20),
        failed_count: failed.length,
        unplaced,
        cached: regions.reduce((sum, region) => sum + region.results.reduce((count, app) => count + (app.cached ?? 0), 0), 0),
      })
    })
    .catch(error => cloudlogErr({ requestId: c.get('requestId'), message: 'plugin state prewarm failed', error: serializeError(error) }))
  void backgroundTask(c, run)
}
