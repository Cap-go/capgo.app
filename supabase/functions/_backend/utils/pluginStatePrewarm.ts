// Fans a plugin state prewarm out to every regional plugin worker. Each one
// runs in a single data center (placement hint), so one call per regional
// hostname warms the cache that region's devices read. The hostname matters:
// cache keys include it, and the snippet sends devices to these hostnames.
// See plugin_runtime/utils/pluginStatePrewarm.ts.

import type { KVNamespace, R2Bucket, R2ObjectBody } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { PluginStatePointer } from '../plugin_runtime/utils/pluginStateFormat.ts'
import type { PushedPluginStateApp, PushedPluginStateEntry, PushedPluginStateKind } from '../plugin_runtime/utils/pluginStatePushPrewarm.ts'
import type { PluginRegion } from './pluginRegionTargets.ts'
import { getRuntimeKey } from 'hono/adapter'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from '../plugin_runtime/utils/pluginStateFormat.ts'
import { PREWARM_CALL_TIMEOUT_MS, PREWARM_MANIFEST_CONCURRENCY, PREWARM_MAX_APPS } from '../plugin_runtime/utils/pluginStatePrewarmLimits.ts'
import { gzipBytesBounded, MAX_PUSH_PREWARM_BYTES, MAX_PUSH_PREWARM_COMPRESSED_BYTES, PayloadTooLargeError, prewarmBundles } from '../plugin_runtime/utils/pluginStatePushPrewarm.ts'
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

interface PrewarmSlots {
  open: number
  waiting: (() => boolean)[]
}

/**
 * Slots per invocation (keyed by its request): overlapping runs of one drain
 * share them, and an invocation that is cancelled cannot hold slots another
 * invocation waits for. A call's timeout only starts once it holds a slot.
 */
const prewarmSlots = new WeakMap<object, PrewarmSlots>()

function releasePrewarmSlot(slots: PrewarmSlots) {
  for (let next = slots.waiting.shift(); next; next = slots.waiting.shift()) {
    if (next())
      return
  }
  slots.open--
}

/** Take a prewarm slot before `endsAt`, or reject when the assembly budget expires. */
async function acquirePrewarmSlot(c: Context, endsAt: number): Promise<boolean> {
  const key = c.req.raw
  let slots = prewarmSlots.get(key)
  if (!slots) {
    slots = { open: 0, waiting: [] }
    prewarmSlots.set(key, slots)
  }
  const wait = endsAt - Date.now()
  if (wait <= 0)
    return false
  if (slots.open < PREWARM_CONNECTIONS) {
    slots.open++
    return true
  }
  return new Promise((resolve) => {
    const admit = () => {
      clearTimeout(timer)
      const admitted = Date.now() < endsAt
      resolve(admitted)
      return admitted
    }
    const timer = setTimeout(() => {
      const index = slots!.waiting.indexOf(admit)
      if (index >= 0)
        slots!.waiting.splice(index, 1)
      resolve(false)
    }, wait)
    slots!.waiting.push(admit)
  })
}

async function withPrewarmConnectionUntil<T>(c: Context, endsAt: number, run: () => Promise<T>): Promise<T> {
  const key = c.req.raw
  let slots = prewarmSlots.get(key)
  if (!slots) {
    slots = { open: 0, waiting: [] }
    prewarmSlots.set(key, slots)
  }
  if (!await acquirePrewarmSlot(c, endsAt))
    throw new Error('push prewarm assembly budget exhausted')
  try {
    return await run()
  }
  finally {
    releasePrewarmSlot(slots)
  }
}

/** Stay inside the 30 s waitUntil window that runs the background prewarm. */
export const PREWARM_TOTAL_BUDGET_MS = 20_000
/** Let the zone purge reach every data center before refilling it. */
export const PREWARM_AFTER_PURGE_DELAY_MS = 1000
/** EU push assembly runs in WEUR during the post-purge delay before dispatching regions. */
export const PUSH_ASSEMBLY_BUDGET_MS = 4000
const PUSH_READ_TIMEOUT_MS = 1500
const PUSH_ASSEMBLY_CONCURRENCY = 4
/** Cap serialized push JSON retained before grouping; parsed in-flight apps are bounded by concurrency. */
export const PUSH_ASSEMBLY_MAX_RETAINED_JSON_BYTES = 24 * 1024 * 1024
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

async function mapConcurrent<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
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
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

function createManifestLimiter(limit = PREWARM_MANIFEST_CONCURRENCY) {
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

function readWithTimeout<T>(
  c: Context,
  read: () => Promise<T>,
  what: string,
  budgetEndsAt: number,
  dispose?: (abandoned: T) => void,
): Promise<T> {
  if (budgetEndsAt - Date.now() <= 0)
    return Promise.reject(new Error('push prewarm assembly budget exhausted'))
  return withPrewarmConnectionUntil(c, budgetEndsAt, () => {
    const remaining = Math.min(PUSH_READ_TIMEOUT_MS, budgetEndsAt - Date.now())
    if (remaining <= 0)
      return Promise.reject(new Error('push prewarm assembly budget exhausted'))
    const running = Promise.resolve().then(read)
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      running,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          void running.then(value => dispose?.(value), () => undefined)
          reject(new Error(`${what} timed out`))
        }, remaining)
      }),
    ]).finally(() => clearTimeout(timer))
  })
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

async function assemblePushedApp(
  c: Context,
  store: KVNamespace,
  pointers: R2Bucket,
  appId: string,
  budgetEndsAt: number,
  withManifestSlot: <T>(run: () => Promise<T>) => Promise<T>,
): Promise<PushedPluginStateApp> {
  const appLogicalKey = await pluginStateAppKey(appId)
  const appResult = await readPushEntry(c, store, pointers, {
    kind: 'app',
    params: { app_id: appId },
    logicalKey: appLogicalKey,
    parse: parsePluginStateApp,
  }, budgetEndsAt)

  if (appResult.parsed && appResult.parsed.app_id !== appId)
    throw new Error('app state identity mismatch')

  if (!appResult.parsed || !appResult.parsed.exists) {
    return {
      app_id: appId,
      revision: appResult.entry.revision,
      entries: [appResult.entry],
    }
  }

  const manifestIds = new Set(appResult.parsed.manifest_ids ?? [])
  const bundles = prewarmBundles(appResult.parsed)
  const extraEntries = await Promise.all(bundles.flatMap(bundle => [
    pluginStateVersionKey(appId, bundle.name).then(logicalKey => readPushEntry(c, store, pointers, {
      kind: 'version',
      params: { app_id: appId, name: bundle.name },
      logicalKey,
      parse: parsePluginStateVersion,
    }, budgetEndsAt).then(res => res.entry)),
    ...(manifestIds.has(bundle.id)
      ? [withManifestSlot(() => readPushEntry(c, store, pointers, {
          kind: 'manifest',
          params: { app_id: appId, version_id: String(bundle.id) },
          logicalKey: pluginStateManifestKey(bundle.id),
          parse: parsePluginStateManifestStorage,
        }, budgetEndsAt)).then((res) => {
          if (res.parsed && (res.parsed.app_id !== appId || String(res.parsed.version_id) !== String(bundle.id)))
            throw new Error('manifest identity mismatch')
          return res.entry
        })]
      : []),
  ]))

  return {
    app_id: appId,
    revision: appResult.entry.revision,
    entries: [appResult.entry, ...extraEntries],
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

async function preparePrewarmBatches(
  c: Context,
  unique: string[],
  assemblyEndsAt: number,
  maxRetainedJsonBytes = PUSH_ASSEMBLY_MAX_RETAINED_JSON_BYTES,
): Promise<PreparedPrewarmBatch[]> {
  const env = c.env as { PLUGIN_STATE?: KVNamespace, PLUGIN_STATE_POINTERS?: R2Bucket } | undefined
  const store = env?.PLUGIN_STATE
  const pointers = env?.PLUGIN_STATE_POINTERS
  if (!store || !pointers) {
    const legacy: PreparedPrewarmBatch[] = []
    for (let i = 0; i < unique.length; i += PREWARM_MAX_APPS)
      legacy.push(legacyPullBatch(unique.slice(i, i + PREWARM_MAX_APPS)))
    return legacy
  }

  const withManifestSlot = createManifestLimiter(PREWARM_MANIFEST_CONCURRENCY)
  const fallbackAppIds: string[] = []
  const packable: SerializedPushApp[] = []
  let retainedJsonBytes = 0
  const packMutex = { locked: false, queue: [] as (() => void)[] }

  const withPackLock = async <T>(run: () => T | Promise<T>): Promise<T> => {
    while (packMutex.locked)
      await new Promise<void>(resolve => packMutex.queue.push(resolve))
    packMutex.locked = true
    try {
      return await run()
    }
    finally {
      packMutex.locked = false
      const next = packMutex.queue.shift()
      if (next)
        next()
    }
  }

  await mapConcurrent(unique, PUSH_ASSEMBLY_CONCURRENCY, async (appId) => {
    if (Date.now() >= assemblyEndsAt) {
      fallbackAppIds.push(appId)
      return
    }
    try {
      const app = await assemblePushedApp(c, store, pointers, appId, assemblyEndsAt, withManifestSlot)
      const json = JSON.stringify(app)
      const bytes = utf8Encoder.encode(json).byteLength
      await withPackLock(() => {
        if (bytes + PUSH_WRAPPER_OVERHEAD_BYTES > MAX_PUSH_PREWARM_BYTES)
          fallbackAppIds.push(app.app_id)
        else if (retainedJsonBytes + bytes > maxRetainedJsonBytes)
          fallbackAppIds.push(app.app_id)
        else {
          packable.push({ appId: app.app_id, json, bytes })
          retainedJsonBytes += bytes
        }
      })
    }
    catch {
      fallbackAppIds.push(appId)
    }
  })

  const pushGroups: SerializedPushApp[][] = []
  let currentGroup: SerializedPushApp[] = []
  let currentBytes = PUSH_WRAPPER_OVERHEAD_BYTES
  for (const item of packable) {
    const addedBytes = item.bytes + (currentGroup.length > 0 ? 1 : 0)
    if (currentGroup.length > 0 && (currentGroup.length >= PREWARM_MAX_APPS || currentBytes + addedBytes > MAX_PUSH_PREWARM_BYTES)) {
      pushGroups.push(currentGroup)
      currentGroup = []
      currentBytes = PUSH_WRAPPER_OVERHEAD_BYTES
    }
    currentGroup.push(item)
    currentBytes += item.bytes + (currentGroup.length > 1 ? 1 : 0)
  }
  if (currentGroup.length > 0)
    pushGroups.push(currentGroup)

  const encodePushGroup = async (items: SerializedPushApp[]): Promise<PreparedPrewarmBatch[]> => {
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
          return [...await encodePushGroup(items.slice(0, mid)), ...await encodePushGroup(items.slice(mid))]
        }
        fallbackAppIds.push(items[0].appId)
        return []
      }
      return [{ isPush: true, appIds, headers: { 'content-type': 'application/json' }, body: rawJson }]
    }
  }

  const batches: PreparedPrewarmBatch[] = []
  for (const group of pushGroups)
    batches.push(...await encodePushGroup(group))

  for (let i = 0; i < fallbackAppIds.length; i += PREWARM_MAX_APPS)
    batches.push(legacyPullBatch(fallbackAppIds.slice(i, i + PREWARM_MAX_APPS)))

  return batches
}

/** Test hook for EU push assembly batching. */
export async function preparePrewarmBatchesForTests(
  c: Context,
  unique: string[],
  assemblyEndsAt: number,
  maxRetainedJsonBytes?: number,
) {
  return preparePrewarmBatches(c, unique, assemblyEndsAt, maxRetainedJsonBytes)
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

async function runPrewarmPluginStateRegions(c: Context, appIds: string[], delayMs: number): Promise<RegionPrewarmResult[]> {
  const targets = pluginStatePrewarmTargets(c)
  const unique = [...new Set(appIds)]
  if (!targets.length || !unique.length)
    return []
  const secret = getEnv(c, 'API_SECRET')
  if (!secret)
    throw new PrewarmNotConfigured()
  const runStartedAt = Date.now()
  const dispatchAfter = runStartedAt + delayMs
  const assemblyEndsAt = runStartedAt + PUSH_ASSEMBLY_BUDGET_MS
  const lastStart = dispatchAfter + PREWARM_TOTAL_BUDGET_MS - PREWARM_CALL_TIMEOUT_MS
  const delay = delayMs > 0 ? new Promise<void>(resolve => setTimeout(resolve, delayMs)) : Promise.resolve()
  // Overlap EU R2/KV assembly with the purge propagation delay, then fan out once delayMs elapses.
  const [batches] = await Promise.all([preparePrewarmBatches(c, unique, assemblyEndsAt), delay])
  const calls: { region: PluginRegion, batch: PreparedPrewarmBatch }[] = []
  for (const batch of batches) {
    for (const region of targets)
      calls.push({ region, batch })
  }
  const budgetExhausted = (region: PluginRegion): RegionPrewarmResult => ({
    region: region.name,
    status: null,
    placement: null,
    results: [],
    error: 'budget_exhausted',
  })
  return Promise.all(calls.map(({ region, batch }) => withPrewarmConnectionUntil(c, lastStart, async (): Promise<RegionPrewarmResult> => Date.now() <= lastStart
    ? prewarmRegion(region, secret, batch, lastStart)
    : budgetExhausted(region))
    .catch((error: unknown) => error instanceof Error && error.message === 'push prewarm assembly budget exhausted'
      ? budgetExhausted(region)
      : Promise.reject(error))))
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
