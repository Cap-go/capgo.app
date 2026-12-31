import { Buffer } from 'node:buffer'
import type { Context } from 'hono'
import { isPluginStateGeneration } from './pluginStateFormat.ts'
import { getEnv } from './utils.ts'

/**
 * Regional sharded Durable Object store for plugin state documents.
 *
 * Keeps a fixed 16-shard SQLite Durable Object pool per regional plugin worker
 * (`ps-region:<regionCode>:<0..15>`) placed via `locationHint` near that
 * worker's users, providing a warm regional fallback behind `caches.default`
 * without adding primary-DB or per-object-per-app fan-out.
 *
 * IMPORTANT: When `PLUGIN_STATE_REGION_DO` is bound in Wrangler/workerd, `c.env`
 * holds a DurableObjectNamespace object for `PLUGIN_STATE_REGION_DO`. Use the
 * `PLUGIN_STATE_REGION_DO_ENABLED=off` secret (or a string `'off'` in tests) as
 * the emergency kill switch so we never touch the namespace binding as a string.
 */

export const PLUGIN_STATE_REGION_SHARDS = 16
export const PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES = 1_572_864 // 1.5 MiB
export const PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES = 256
export const PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES = 8 * 1024 * 1024 // 8 MiB
export const PLUGIN_STATE_REGION_DO_TTL_MS = 24 * 60 * 60 * 1000 // 24h backstop matching DOCUMENT_CACHE_TTL_SECONDS
export const PLUGIN_STATE_REGION_DO_PRUNE_BATCH = 64
export const PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS = 4096
export const PLUGIN_STATE_REGION_DO_READ_TIMEOUT_MS = 50
export const PLUGIN_STATE_REGION_DO_WRITE_TIMEOUT_MS = 500
export const PLUGIN_STATE_REGION_SYNC_PATH = '/plugin_state/region_sync'

export const PLUGIN_STATE_REGION_DO_GET_URL = 'https://plugin-state-region.capgo.internal/get'
export const PLUGIN_STATE_REGION_DO_PUT_URL = 'https://plugin-state-region.capgo.internal/put'
export const PLUGIN_STATE_REGION_DO_DELETE_URL = 'https://plugin-state-region.capgo.internal/delete'
export const PLUGIN_STATE_REGION_DO_DELETE_APP_URL = 'https://plugin-state-region.capgo.internal/delete_app'

export type DurableObjectLocationHint = 'wnam' | 'enam' | 'sam' | 'weur' | 'eeur' | 'apac' | 'oc' | 'afr' | 'me'

export interface PluginStateRegionDoc {
  cacheKey: string
  revision: string | null
  body: string
  updatedAt: number
}

export interface PluginStateRegionPutDoc {
  appId?: string
  cacheKey: string
  revision: string | null
  body: string
}

export interface PluginStateRegionPutResult {
  stored: number
  skippedStale: number
  skippedOversize: number
}

export interface PluginStateRegionStub {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

export interface PluginStateRegionNamespace {
  idFromName: (name: string) => unknown
  get: (id: unknown, options?: { locationHint?: DurableObjectLocationHint }) => PluginStateRegionStub
}

export const REGION_TO_LOCATION_HINT: Readonly<Record<string, DurableObjectLocationHint>> = {
  eu: 'weur',
  na: 'enam',
  sa: 'sam',
  oc: 'oc',
  as: 'apac',
  hk: 'apac',
  jp: 'apac',
  af: 'afr',
  me: 'me',
}

const REGION_ENV_RE = /^capgo_plugin-([a-z]{2})-(?:prod|preprod)$/
const INTEGER_REVISION_RE = /^\d+$/

type AnyContext = Context<any>

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

export function fnv1a32(input: string): number {
  let hash = 0x811C9DC5
  for (let i = 0; i < input.length; i++) {
    let cp = input.charCodeAt(i)
    if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < input.length) {
      const low = input.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) {
        cp = ((cp - 0xD800) << 10) + (low - 0xDC00) + 0x10000
        i++
      }
    }
    hash ^= cp
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function pluginStateRegionShard(appId: string): number {
  return fnv1a32(appId) % PLUGIN_STATE_REGION_SHARDS
}

export function derivePluginStateRegionCode(envName: string | undefined): string {
  const normalized = envName?.trim() ?? ''
  const match = REGION_ENV_RE.exec(normalized)
  if (match)
    return match[1]!
  if (normalized === 'capgo_plugin-local')
    return 'local'
  return 'eu'
}

export function locationHintForRegion(regionCode: string): DurableObjectLocationHint {
  return REGION_TO_LOCATION_HINT[regionCode] ?? 'weur'
}

export function pluginStateRegionDoName(regionCode: string, shard: number): string {
  return `ps-region:${regionCode}:${shard}`
}

/** Monotonic generation/revision check (`incoming >= existing`). */
export function isRevisionAtLeast(incoming: string | null, existing: string | null): boolean {
  if (existing === null)
    return true
  if (incoming === null)
    return false
  if (incoming === existing)
    return true
  if ((isPluginStateGeneration(incoming) && isPluginStateGeneration(existing))
    || (INTEGER_REVISION_RE.test(incoming) && INTEGER_REVISION_RE.test(existing))) {
    return BigInt(incoming) >= BigInt(existing)
  }
  return incoming >= existing
}

export function getPluginStateRegionDoNamespace(c: AnyContext): PluginStateRegionNamespace | null {
  const ns = (c.env as { PLUGIN_STATE_REGION_DO?: unknown } | undefined)?.PLUGIN_STATE_REGION_DO
  if (!ns || typeof ns !== 'object')
    return null
  const candidate = ns as Partial<PluginStateRegionNamespace>
  if (typeof candidate.idFromName !== 'function' || typeof candidate.get !== 'function')
    return null
  return candidate as PluginStateRegionNamespace
}

function readEnvString(c: AnyContext, key: string): string {
  const raw = (c.env as Record<string, unknown> | undefined)?.[key]
  if (typeof raw === 'string')
    return raw
  const fallback = getEnv(c, key) as unknown
  return typeof fallback === 'string' ? fallback : ''
}

export function isPluginStateRegionDoEnabled(c: AnyContext): boolean {
  if (!getPluginStateRegionDoNamespace(c))
    return false
  if (readEnvString(c, 'PLUGIN_STATE_REGION_DO_ENABLED').trim().toLowerCase() === 'off')
    return false
  // Guard both switch names safely; never coerce the DO namespace object to string.
  if (readEnvString(c, 'PLUGIN_STATE_REGION_DO').trim().toLowerCase() === 'off')
    return false
  return true
}

export function getPluginStateRegionStub(c: AnyContext, appId: string): PluginStateRegionStub | null {
  if (!appId || !isPluginStateRegionDoEnabled(c))
    return null
  const ns = getPluginStateRegionDoNamespace(c)
  if (!ns)
    return null
  const regionCode = derivePluginStateRegionCode(readEnvString(c, 'ENV_NAME'))
  const shard = pluginStateRegionShard(appId)
  const id = ns.idFromName(pluginStateRegionDoName(regionCode, shard))
  return ns.get(id, { locationHint: locationHintForRegion(regionCode) })
}

async function fetchStubJson<T>(
  stub: PluginStateRegionStub,
  url: string,
  payload: unknown,
  timeoutMs: number,
): Promise<T | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, timeoutMs)
  })
  const request = stub.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: controller.signal,
  }).then(async (response) => {
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    return await response.json() as T
  }).catch(() => null)

  try {
    return await Promise.race([request, timeout])
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
  }
}

export async function readPluginStateRegionDoc(
  c: AnyContext,
  appId: string,
  cacheKey: string,
  timeoutMs = PLUGIN_STATE_REGION_DO_READ_TIMEOUT_MS,
): Promise<{ revision: string | null, body: string, updatedAt: number } | null> {
  if (!cacheKey)
    return null
  const stub = getPluginStateRegionStub(c, appId)
  if (!stub)
    return null
  const data = await fetchStubJson<{ hit?: unknown, doc?: { revision?: unknown, body?: unknown, updatedAt?: unknown } }>(
    stub,
    PLUGIN_STATE_REGION_DO_GET_URL,
    { cacheKey },
    timeoutMs,
  )
  if (!data || data.hit !== true || !data.doc || typeof data.doc.body !== 'string')
    return null
  const updatedAt = typeof data.doc.updatedAt === 'number' && Number.isFinite(data.doc.updatedAt) ? data.doc.updatedAt : 0
  if (updatedAt <= 0 || Date.now() - updatedAt >= PLUGIN_STATE_REGION_DO_TTL_MS)
    return null
  const revision = typeof data.doc.revision === 'string' && data.doc.revision.length > 0
    ? data.doc.revision
    : null
  return { revision, body: data.doc.body, updatedAt }
}

export async function putPluginStateRegionDocs(
  c: AnyContext,
  appId: string,
  docs: readonly PluginStateRegionPutDoc[],
  timeoutMs = PLUGIN_STATE_REGION_DO_WRITE_TIMEOUT_MS,
): Promise<PluginStateRegionPutResult | null> {
  if (!docs.length)
    return { stored: 0, skippedStale: 0, skippedOversize: 0 }
  const stub = getPluginStateRegionStub(c, appId)
  if (!stub)
    return null
  const valid: PluginStateRegionPutDoc[] = []
  let skippedOversize = 0
  for (const doc of docs) {
    if (!doc.cacheKey || typeof doc.body !== 'string')
      continue
    if (utf8ByteLength(doc.body) > PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES) {
      skippedOversize++
      continue
    }
    valid.push({ ...doc, appId: doc.appId || appId })
  }
  if (!valid.length)
    return { stored: 0, skippedStale: 0, skippedOversize }
  const result = await fetchStubJson<Partial<PluginStateRegionPutResult>>(
    stub,
    PLUGIN_STATE_REGION_DO_PUT_URL,
    { docs: valid },
    timeoutMs,
  )
  if (!result)
    return null
  return {
    stored: typeof result.stored === 'number' ? result.stored : 0,
    skippedStale: typeof result.skippedStale === 'number' ? result.skippedStale : 0,
    skippedOversize: skippedOversize + (typeof result.skippedOversize === 'number' ? result.skippedOversize : 0),
  }
}

export async function deletePluginStateRegionDocs(
  c: AnyContext,
  appId: string,
  cacheKeys: readonly string[],
  timeoutMs = PLUGIN_STATE_REGION_DO_WRITE_TIMEOUT_MS,
): Promise<{ deleted: number } | null> {
  const keys = cacheKeys.filter(key => typeof key === 'string' && key.length > 0)
  if (!keys.length)
    return { deleted: 0 }
  const stub = getPluginStateRegionStub(c, appId)
  if (!stub)
    return null
  const result = await fetchStubJson<{ deleted?: unknown }>(
    stub,
    PLUGIN_STATE_REGION_DO_DELETE_URL,
    { cacheKeys: keys },
    timeoutMs,
  )
  if (!result)
    return null
  return { deleted: typeof result.deleted === 'number' ? result.deleted : 0 }
}

export async function deletePluginStateRegionApp(
  c: AnyContext,
  appId: string,
  timeoutMs = PLUGIN_STATE_REGION_DO_WRITE_TIMEOUT_MS,
): Promise<{ deleted: number } | null> {
  if (!appId)
    return { deleted: 0 }
  const stub = getPluginStateRegionStub(c, appId)
  if (!stub)
    return null
  const result = await fetchStubJson<{ deleted?: unknown }>(
    stub,
    PLUGIN_STATE_REGION_DO_DELETE_APP_URL,
    { appId },
    timeoutMs,
  )
  if (!result)
    return null
  return { deleted: typeof result.deleted === 'number' ? result.deleted : 0 }
}
