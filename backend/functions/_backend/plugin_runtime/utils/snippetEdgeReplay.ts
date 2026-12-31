import type { AnalyticsEngineDataset, Fetcher, Queue, R2Bucket } from '@cloudflare/workers-types'
import type { SnippetBlockedAction, SnippetEdgeReplay } from './snippetEdgeAnswer.ts'
import { isRunningVersionAction } from '../plugins/stats_actions.ts'
import { getActiveAppLogDebugDeviceKeys } from './appLogDebugLease.ts'
import { APP_LOG_DROPPED_ACTIONS } from './appLogSampling.ts'
import { writeAnalyticsDataPoint } from './analyticsEngineWrite.ts'
import { cloudlog } from './logging.ts'
import { channelSelfRequestSchema, updateRequestSchema } from './plugin_validation.ts'
import { safeParseSchema } from './schema_validation.ts'
import { isSnippetBlockedAction, markSnippetEdgeReplay, SNIPPET_EDGE_REPLAY_DEVICE_MAX_AGE_MS } from './snippetEdgeAnswer.ts'

/**
 * Stats of the requests the Cloudflare Snippet answered without a worker
 * (snippetEdgeAnswer.ts).
 *
 * Every snippet answer carries `X-Capgo-Edge-Stat`. A zone Logpush job
 * (http_requests, custom response field `x-capgo-edge-stat`) writes those
 * lines to R2, R2 event notifications queue each file, and the plugin
 * worker's queue consumer:
 * 1. reads the file and splits the stat lines into chunks sized to Analytics
 *    Engine's 250 data points per invocation, gzips each chunk and packs many
 *    of them into one replay queue message (one 64 KB billing unit): queues
 *    bill every write, read and delete per message and per 64 KB
 * 2. replays every chunk in its own invocation through the plugin app, in
 *    process: /stats runs its normal handler, /updates only writes the stats
 *    of the up-to-date or auto-update blocked answer the snippet gave
 *    (recordSnippetUpToDate), PUT /channel_self only writes its `getChannel`
 *    stat (recordSnippetChannelSelf)
 *
 * Both steps run in the worker's placement data center: queue invocations are
 * not placed, so the queue handler relays each message (each chunk of a packed
 * message, so every chunk keeps its own invocation) to its own fetch handler
 * through the PLACED_SELF service binding (consumeSnippetEdgeStatsMessage).
 *
 * Delivery is at least once, without a dedupe store: a file is deleted once
 * all its chunks are queued (a repeated notification then finds nothing), a
 * failed send resumes from the failed group, and only the records that failed
 * a replay are queued again. A packed message whose chunk relays fail queues
 * the failed chunks still under `MAX_REPLAY_ATTEMPTS`, plus any unstarted
 * chunks held back when the first wave fails completely, and is acked.
 */
export const SNIPPET_EDGE_STAT_HEADER = 'x-capgo-edge-stat'
export const ONPREM_CACHED_HEADER = 'x-onprem-cached'
export const ONPREM_APP_ID_HEADER = 'x-onprem-app-id'
export const ONPREM_COUNT_HEADER = 'x-onprem-count'
export const ONPREM_EDGE_AGG_FALLBACK_APP_ID = '__edge_agg__'
/** Reserve headroom under Analytics Engine's 250 data points per invocation limit. */
export const MAX_ONPREM_AGG_POINTS_PER_FILE = 240
const MAX_ONPREM_COUNT_PER_LINE = 1000
const ONPREM_UPDATES_PATHS = new Set(['/updates', '/plugin/updates'])
const ONPREM_STATS_PATHS = new Set(['/stats', '/plugin/stats'])
/** Per replay message: Analytics Engine allows 250 data points per invocation. */
const MAX_POINTS_PER_CHUNK = 200
/** Queue messages are limited to 128 KB (UTF-8 bytes of the serialized body). */
const MAX_BYTES_PER_CHUNK = 100_000
/** sendBatch: at most 100 messages and 256 KB per call. */
const MAX_MESSAGES_PER_SEND = 100
const MAX_BYTES_PER_SEND = 240_000
/** Packed replay message: gzipped chunks under one 64 KB billing unit (v8 serialization adds a few bytes per chunk). */
const MAX_PACKED_BYTES = 60_000
/**
 * Raw bytes per packed chunk: gzip never grows its input by more than ~0.1%
 * plus a few header bytes, so every compressed chunk fits MAX_PACKED_BYTES.
 * Only a single record over this size (up to MAX_BYTES_PER_CHUNK, still under
 * the 128 KB queue limit) makes a chunk that can exceed it; it is sent alone.
 */
export const MAX_RAW_BYTES_PER_PACKED_CHUNK = 59_000
/** Each chunk of a packed message is relayed through a service binding: 32 per invocation at most. */
const MAX_CHUNKS_PER_PACKED = 24
/** Bounds concurrent chunk relays to Cloudflare Workers' 6 simultaneous outbound connection limit. */
export const SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY = 6
/** Bounds concurrent queue batch messages under Workers' 6-connection limit (leaving headroom for alerts/retries). */
export const SNIPPET_EDGE_QUEUE_BATCH_CONCURRENCY = 5
const REPLAY_CONCURRENCY = 8
/** Replays of a record that failed (5xx or a throw), including the first one. */
export const MAX_REPLAY_ATTEMPTS = 3
/** Fallback worst-case Analytics Engine points per unparsed event: APP_LOG (twice with customIdBlocked), DEVICE_USAGE, DEVICE_INFO. */
const POINTS_PER_EVENT = 4
const DROPPED_APP_LOG_ACTIONS: ReadonlySet<string> = new Set(APP_LOG_DROPPED_ACTIONS)
const MAX_MANIFEST_FILE_FAIL_PER_FILE = 3
/** Reserve half the stale-replay window for queue transit before letting an older record suppress a newer one. */
const COALESCING_FRESH_DEVICE_MAX_AGE_MS = SNIPPET_EDGE_REPLAY_DEVICE_MAX_AGE_MS / 2

interface TrackedDeviceState {
  sig: string
  eventTime?: number
}

export interface SnippetEdgeStatRecord {
  /** 'updates' | 'stats' | 'channel_self' (PUT, get channel) */
  e: 'updates' | 'stats' | 'channel_self'
  /** Raw request body. */
  b: string
  /** /updates answer: the bundle the snippet said is current (or offered when `k === 'offer'`). */
  n?: string
  /** /updates v7 answer: the auto-update strategy block's stats action (else up to date). */
  a?: SnippetBlockedAction
  /** /updates v9 answer: 'offer' when the snippet served a positive bundle offer. */
  k?: 'offer'
  /** /updates v9 offer answer: channel id that served the offer. */
  ci?: number
  /** /updates v9 offer answer: channel name that served the offer. */
  cn?: string
  ip?: string
  colo?: string
  country?: string
  /** Device network, so the replay skips the provider IP lookup like a live request. */
  asn?: number
  /** Unix ms of the snippet answer. */
  t?: number
}

const edgeStatDecoder = new TextDecoder()

function base64UrlDecode(value: string) {
  // Keep the same alphabet and padding rules for both native and legacy decoders.
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  if (typeof Uint8Array.fromBase64 === 'function')
    return edgeStatDecoder.decode(Uint8Array.fromBase64(padded))

  const binary = atob(padded)
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
  return edgeStatDecoder.decode(bytes)
}

/** `X-Capgo-Edge-Stat` value: base64url(JSON { e, b, n?, a?, k?, ci?, cn? }), written by the snippet. */
export function decodeSnippetEdgeStat(value: string): SnippetEdgeStatRecord | null {
  try {
    const parsed = JSON.parse(base64UrlDecode(value)) as Partial<SnippetEdgeStatRecord>
    if ((parsed.e !== 'updates' && parsed.e !== 'stats' && parsed.e !== 'channel_self') || typeof parsed.b !== 'string')
      return null
    if (parsed.e === 'updates' && typeof parsed.n !== 'string')
      return null
    if (parsed.a !== undefined && (parsed.e !== 'updates' || !isSnippetBlockedAction(parsed.a)))
      return null
    if (parsed.k !== undefined && (parsed.k !== 'offer' || parsed.e !== 'updates' || parsed.a !== undefined || parsed.n === 'builtin'))
      return null
    const hasCi = parsed.ci !== undefined
    const hasCn = parsed.cn !== undefined
    if (hasCi !== hasCn)
      return null
    if (hasCi && (parsed.k !== 'offer' || typeof parsed.ci !== 'number' || !Number.isSafeInteger(parsed.ci) || parsed.ci <= 0 || typeof parsed.cn !== 'string' || !parsed.cn || parsed.cn.length > 128))
      return null
    return {
      e: parsed.e,
      b: parsed.b,
      ...(parsed.e === 'updates' ? { n: parsed.n } : {}),
      ...(parsed.a !== undefined ? { a: parsed.a } : {}),
      ...(parsed.k === 'offer' ? { k: 'offer' as const } : {}),
      ...(hasCi ? { ci: parsed.ci, cn: parsed.cn } : {}),
    }
  }
  catch {
    return null
  }
}

function headerValueByName(headers: unknown, name: string) {
  if (!headers || typeof headers !== 'object')
    return null
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target && typeof value === 'string' && value)
      return value
  }
  return null
}

function headerValue(headers: unknown) {
  return headerValueByName(headers, SNIPPET_EDGE_STAT_HEADER)
}

export type OnPremExternalKind = 'get' | 'stats'

export interface OnPremAggregateEntry {
  appId: string
  kind: OnPremExternalKind
  count: number
}

export interface OnPremExternalDataPoint {
  blobs: [string, OnPremExternalKind, string, string]
  doubles: [number, number]
  indexes: [string]
}

function parseOnPremCountHeader(raw: string | null) {
  if (!raw)
    return 1
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed))
    return 1
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed <= 0)
    return 1
  return Math.min(parsed, MAX_ONPREM_COUNT_PER_LINE)
}

/**
 * Extracts a cached on-prem `/updates` or `/stats` hit from one Logpush NDJSON
 * line. Only `x-onprem-cached: true` is counted here because misses
 * (`x-onprem-cached: false`) already ran `onPremStats` in the plugin worker.
 */
export function parseOnPremLogpushLine(line: string): OnPremAggregateEntry | null {
  if (!line.includes('onprem-cached') && !line.includes('Onprem-Cached'))
    return null
  try {
    const row = JSON.parse(line) as Record<string, unknown>
    const cached = headerValueByName(row.ResponseHeaders, ONPREM_CACHED_HEADER)
    if (cached?.toLowerCase() !== 'true')
      return null
    const path = typeof row.ClientRequestPath === 'string' ? row.ClientRequestPath : ''
    let kind: OnPremExternalKind | null = null
    if (ONPREM_UPDATES_PATHS.has(path))
      kind = 'get'
    else if (ONPREM_STATS_PATHS.has(path))
      kind = 'stats'
    if (!kind)
      return null
    const rawAppId = headerValueByName(row.ResponseHeaders, ONPREM_APP_ID_HEADER)?.trim()
    const appId = rawAppId ? rawAppId.slice(0, 255) : ONPREM_EDGE_AGG_FALLBACK_APP_ID
    const count = parseOnPremCountHeader(headerValueByName(row.ResponseHeaders, ONPREM_COUNT_HEADER))
    return { appId, kind, count }
  }
  catch {
    return null
  }
}

export function accumulateOnPremLogpushLine(line: string, totals: Map<string, OnPremAggregateEntry>) {
  const entry = parseOnPremLogpushLine(line)
  if (!entry)
    return
  const key = `${entry.kind}\0${entry.appId}`
  const existing = totals.get(key)
  if (existing)
    existing.count += entry.count
  else
    totals.set(key, { ...entry })
}

/**
 * Collapses per-(app_id, kind) counts for one Logpush file into Analytics Engine
 * data points weighted via `double2`. Keeps the heaviest apps individually and
 * folds any overflow tail into `__edge_agg__` so totals stay lossless while
 * respecting Analytics Engine's 250-point-per-invocation ceiling.
 */
export function buildOnPremExternalDataPoints(
  totals: Map<string, OnPremAggregateEntry>,
  maxPoints = MAX_ONPREM_AGG_POINTS_PER_FILE,
): OnPremExternalDataPoint[] {
  const entries = [...totals.values()]
    .filter(entry => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.appId.localeCompare(b.appId) || a.kind.localeCompare(b.kind))
  if (entries.length === 0)
    return []
  const toPoint = (entry: OnPremAggregateEntry): OnPremExternalDataPoint => ({
    blobs: ['edge_agg', entry.kind, 'unknown', ''],
    doubles: [0, entry.count],
    indexes: [entry.appId],
  })
  if (entries.length <= maxPoints)
    return entries.map(toPoint)
  const individualLimit = Math.max(0, maxPoints - 2)
  const kept = entries.slice(0, individualLimit)
  const tail = entries.slice(individualLimit)
  const overflowByKind = new Map<OnPremExternalKind, number>()
  for (const entry of tail)
    overflowByKind.set(entry.kind, (overflowByKind.get(entry.kind) ?? 0) + entry.count)
  const points = kept.map(toPoint)
  for (const kind of ['get', 'stats'] as const) {
    const count = overflowByKind.get(kind) ?? 0
    if (count > 0)
      points.push(toPoint({ appId: ONPREM_EDGE_AGG_FALLBACK_APP_ID, kind, count }))
  }
  return points
}

export interface LogpushReadStats {
  /** Lines with a stat header that does not decode (e.g. truncated by Logpush): their stats are lost. */
  invalid: number
}

/** Objects this pipeline writes next to the Logpush files: never read as logs. */
export const SNIPPET_EDGE_PROGRESS_PREFIX = '.snippet-edge-progress/'
export const SNIPPET_EDGE_DEAD_PREFIX = '.snippet-edge-dead/'

export function isSnippetEdgeStatsLogKey(key: string) {
  return !key.startsWith(SNIPPET_EDGE_PROGRESS_PREFIX) && !key.startsWith(SNIPPET_EDGE_DEAD_PREFIX)
}

export function logpushPayloadIsGzip(prefix: Uint8Array | undefined) {
  return Boolean(prefix && prefix.length >= 2 && prefix[0] === 0x1F && prefix[1] === 0x8B)
}

function concatByteChunks(chunks: Uint8Array[]) {
  const size = chunks.reduce((total, chunk) => total + chunk.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function zlibPoisonCode(error: Error) {
  return 'code' in error && (error as { code?: string }).code === 'Z_BUF_ERROR'
}

function zlibPoisonMessage(message: string) {
  return message.includes('unexpected end of file')
    || message.includes('incorrect header check')
    || message.includes('invalid block type')
}

/** Payload corruption during gunzip: ack and dead-letter. Transient read errors rethrow. */
export function isLogpushDecodePoisonError(error: unknown) {
  if (!(error instanceof Error))
    return false
  if (error.message.includes('Decompression failed'))
    return true
  const errors = [error, error.cause instanceof Error ? error.cause : null].filter(Boolean) as Error[]
  for (const item of errors) {
    if (zlibPoisonCode(item) || zlibPoisonMessage(item.message))
      return true
  }
  return error.name === 'TypeError' && errors.some(item => zlibPoisonMessage(item.message))
}

/**
 * Buffers until two bytes or EOF, decides gzip from magic bytes (not the object
 * key), and returns a stream that still includes those bytes.
 */
export async function reopenLogpushByteStream(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const buffered: Uint8Array[] = []
  let prefixBytes = 0
  try {
    while (prefixBytes < 2) {
      const chunk = await reader.read()
      if (chunk.done)
        break
      if (chunk.value?.length) {
        buffered.push(chunk.value)
        prefixBytes += chunk.value.length
      }
    }
  }
  catch (error) {
    reader.releaseLock()
    throw error
  }
  const prefix = buffered.length ? concatByteChunks(buffered) : undefined
  const gzip = logpushPayloadIsGzip(prefix)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of buffered)
        controller.enqueue(chunk)
    },
    async pull(controller) {
      const chunk = await reader.read()
      if (chunk.done)
        controller.close()
      else
        controller.enqueue(chunk.value)
    },
    cancel(reason) {
      reader.cancel(reason).catch(() => undefined)
      reader.releaseLock()
    },
  })
  return { stream, gzip }
}

/** One Logpush http_requests line (NDJSON) -> stat record, or null when the snippet did not answer it. */
export function parseLogpushLine(line: string, stats?: LogpushReadStats): SnippetEdgeStatRecord | null {
  // Most lines are worker-served requests: skip them before JSON.parse.
  if (!line.includes(SNIPPET_EDGE_STAT_HEADER))
    return null
  try {
    const row = JSON.parse(line) as Record<string, unknown>
    const value = headerValue(row.ResponseHeaders)
    if (!value)
      return null
    const record = decodeSnippetEdgeStat(value)
    if (!record) {
      if (stats)
        stats.invalid++
      return null
    }
    if (typeof row.ClientIP === 'string' && row.ClientIP)
      record.ip = row.ClientIP
    if (typeof row.ClientCountry === 'string' && row.ClientCountry)
      record.country = row.ClientCountry.toUpperCase()
    if (typeof row.EdgeColoCode === 'string')
      record.colo = row.EdgeColoCode
    if (typeof row.ClientASN === 'number' && row.ClientASN > 0)
      record.asn = row.ClientASN
    // timestamp_format unixnano: ms precision survives the float parse.
    const startNs = Number(row.EdgeStartTimestamp)
    if (Number.isFinite(startNs) && startNs > 0)
      record.t = Math.floor(startNs / 1e6)
    return record
  }
  catch {
    if (stats)
      stats.invalid++
    return null
  }
}

export async function* readLogpushRecords(
  stream: ReadableStream<Uint8Array>,
  stats?: LogpushReadStats,
  onPremTotals?: Map<string, OnPremAggregateEntry>,
): AsyncGenerator<SnippetEdgeStatRecord> {
  const { stream: raw, gzip } = await reopenLogpushByteStream(stream)
  const bytes = gzip ? raw.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>) : raw
  const text = bytes.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>)
  let buffered = ''
  for await (const part of text as unknown as AsyncIterable<string>) {
    if (!part)
      continue
    buffered = buffered ? buffered + part : part
    let start = 0
    let newline = buffered.indexOf('\n', start)
    while (newline !== -1) {
      const line = buffered.slice(start, newline)
      start = newline + 1
      if (line.length > 0) {
        const record = parseLogpushLine(line, stats)
        if (record)
          yield record
        else if (onPremTotals)
          accumulateOnPremLogpushLine(line, onPremTotals)
      }
      newline = buffered.indexOf('\n', start)
    }
    buffered = start === 0 ? buffered : (start < buffered.length ? buffered.slice(start) : '')
  }
  if (buffered.length > 0) {
    const record = parseLogpushLine(buffered, stats)
    if (record)
      yield record
    else if (onPremTotals)
      accumulateOnPremLogpushLine(buffered, onPremTotals)
  }
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

function persistedDeviceStateSignature(body: Record<string, unknown>, country?: string): string {
  return JSON.stringify([
    stringField(body, 'version_name'),
    stringField(body, 'platform'),
    stringField(body, 'plugin_version'),
    stringField(body, 'version_os'),
    stringField(body, 'custom_id'),
    stringField(body, 'version_build'),
    stringField(body, 'defaultChannel'),
    stringField(body, 'key_id'),
    stringField(body, 'install_source'),
    body.is_prod === undefined ? null : Boolean(body.is_prod),
    body.is_emulator === undefined ? null : Boolean(body.is_emulator),
    country ?? '',
  ])
}

function estimateBatchEventPoints(
  item: unknown,
  seenMau: Set<string>,
  lastDeviceState: Map<string, string>,
  country?: string,
  isDebugDeviceKey?: (deviceKey: string) => boolean,
): number {
  if (!item || typeof item !== 'object' || Array.isArray(item))
    return POINTS_PER_EVENT
  const event = item as Record<string, unknown>
  if (typeof event.action !== 'string' || typeof event.device_id !== 'string' || typeof event.app_id !== 'string')
    return POINTS_PER_EVENT
  const deviceKey = `${event.app_id}\0${event.device_id.toLowerCase()}`
  const mauKey = `${deviceKey}\0${stringField(event, 'platform')}\0${stringField(event, 'version_build')}`
  let points = 0
  if (!seenMau.has(mauKey)) {
    seenMau.add(mauKey)
    points += 1 // DEVICE_USAGE deduped by (app_id, device_id, platform, version_build)
  }
  if (isRunningVersionAction(event.action)) {
    const stateSig = persistedDeviceStateSignature(event, country)
    if (lastDeviceState.get(deviceKey) !== stateSig) {
      lastDeviceState.set(deviceKey, stateSig)
      points += 1 // DEVICE_INFO writes only for running-version actions when persisted device state changes
    }
    if (event.action === 'set')
      points += 3 // install + uninstall VERSION_USAGE and uninstall APP_LOG
  }
  else if (event.action.endsWith('_fail')) {
    points += 1 // bundle-level failures can write VERSION_USAGE
  }
  if (!DROPPED_APP_LOG_ACTIONS.has(event.action) || isDebugDeviceKey?.(deviceKey))
    points += 1
  if (stringField(event, 'custom_id').trim() !== '')
    points += 1
  return points
}

function estimateStatsEventPoints(event: unknown, isDebugDeviceKey?: (deviceKey: string) => boolean): number {
  if (!event || typeof event !== 'object' || Array.isArray(event))
    return POINTS_PER_EVENT
  const record = event as Record<string, unknown>
  if (typeof record.action !== 'string' || typeof record.device_id !== 'string' || typeof record.app_id !== 'string')
    return POINTS_PER_EVENT
  const deviceKey = `${record.app_id}\0${record.device_id.toLowerCase()}`
  const appLogPoints = DROPPED_APP_LOG_ACTIONS.has(record.action) && !isDebugDeviceKey?.(deviceKey) ? 0 : 1
  const customIdPoints = stringField(record, 'custom_id').trim() !== '' ? 1 : 0
  // DEVICE_USAGE (1) + DEVICE_INFO (1) + APP_LOG (0 or 1) + customIdBlocked (0 or 1)
  return 2 + appLogPoints + customIdPoints
}

function estimateStatsBatchPoints(events: unknown[], country?: string, isDebugDeviceKey?: (deviceKey: string) => boolean): number {
  if (events.length === 0)
    return 1
  const seenMau = new Set<string>()
  const lastDeviceState = new Map<string, string>()
  let points = 0
  let hasCustomId = false
  for (const item of events) {
    if (item && typeof item === 'object' && !Array.isArray(item) && stringField(item as Record<string, unknown>, 'custom_id').trim() !== '')
      hasCustomId = true
    points += estimateBatchEventPoints(item, seenMau, lastDeviceState, country, isDebugDeviceKey)
  }
  // All events in a batch share one app_id (plugins/stats.ts:447-449) and
  // processStatsEvents returns immediately on the first `need_plan_upgrade`
  // (plugins/stats.ts:684-686), so a cancelled app emits at most one
  // needPlanUpgrade APP_LOG + one DEVICE_INFO (+ one customIdBlocked) per batch.
  const planRejectionFloor = hasCustomId ? 3 : 2
  return Math.max(planRejectionFloor, points)
}

function parsedMatchesDebugDevice(parsed: unknown, isDebugDeviceKey: (deviceKey: string) => boolean): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return false
  const id = recordDeviceIdentity(parsed as Record<string, unknown>)
  return Boolean(id && isDebugDeviceKey(id.deviceKey))
}

/**
 * Tight worst-case upper bound on Analytics Engine `writeDataPoint` calls a
 * replayed record can emit, so chunks pack safely under Cloudflare's 250-point
 * per-invocation limit without under-packing `noNew` / `channel_self` / batches.
 * Accepts an optional pre-parsed `record.b` value to avoid parsing JSON twice.
 */
export function estimateSnippetEdgeRecordPoints(
  record: SnippetEdgeStatRecord,
  isDebugDeviceKey?: (deviceKey: string) => boolean,
  parsedBody?: unknown,
): number {
  if (record.e === 'channel_self') {
    if (!isDebugDeviceKey)
      return 1
    const parsed = parsedBody !== undefined ? parsedBody : parseJsonSafe(record.b)
    return parsedMatchesDebugDevice(parsed, isDebugDeviceKey) ? 2 : 1
  }
  if (record.e === 'updates') {
    if (record.n === 'builtin')
      return 1 // already_on_builtin writes DEVICE_USAGE only
    if (record.k === 'offer')
      return 4 // offer: DEVICE_USAGE + VERSION_USAGE + APP_LOG + DEVICE_INFO
    if (record.a)
      return 3 // blocked: APP_LOG + DEVICE_USAGE + DEVICE_INFO
    if (!isDebugDeviceKey)
      return 2
    const parsed = parsedBody !== undefined ? parsedBody : parseJsonSafe(record.b)
    return parsedMatchesDebugDevice(parsed, isDebugDeviceKey) ? 3 : 2
  }
  const parsed = parsedBody !== undefined ? parsedBody : parseJsonSafe(record.b)
  if (parsed === null)
    return POINTS_PER_EVENT
  if (Array.isArray(parsed))
    return estimateStatsBatchPoints(parsed, record.country, isDebugDeviceKey)
  return estimateStatsEventPoints(parsed, isDebugDeviceKey)
}

function estimateLegacyRecordPoints(record: SnippetEdgeStatRecord): number {
  if (record.e !== 'stats' || !record.b.trimStart().startsWith('['))
    return POINTS_PER_EVENT
  try {
    const events = JSON.parse(record.b) as unknown
    return Math.max(1, Array.isArray(events) ? events.length : 1) * POINTS_PER_EVENT
  }
  catch {
    return POINTS_PER_EVENT
  }
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  }
  catch {
    return null
  }
}

function recordDeviceIdentity(body: Record<string, unknown>): { deviceKey: string, mauKey: string } | null {
  const appId = stringField(body, 'app_id')
  const deviceId = stringField(body, 'device_id').toLowerCase()
  if (!appId || !deviceId)
    return null
  const deviceKey = `${appId}\0${deviceId}`
  const mauKey = `${deviceKey}\0${stringField(body, 'platform')}\0${stringField(body, 'version_build')}`
  return { deviceKey, mauKey }
}

function isCoalescableRecord(record: SnippetEdgeStatRecord): boolean {
  if (record.e === 'channel_self')
    return true
  return record.e === 'updates' && !record.a && record.k !== 'offer'
}

function isValidCoalescableBody(record: SnippetEdgeStatRecord, body: Record<string, unknown>): boolean {
  if (record.e === 'updates')
    return safeParseSchema(updateRequestSchema, body).success
  if (record.e === 'channel_self')
    return safeParseSchema(channelSelfRequestSchema, body).success
  return false
}

function isReplayDeviceStateStale(eventTime: number | undefined, nowMs: number): boolean {
  return typeof eventTime === 'number' && nowMs - eventTime > SNIPPET_EDGE_REPLAY_DEVICE_MAX_AGE_MS
}

function canSuppressDeviceState(
  previous: TrackedDeviceState | undefined,
  stateSig: string,
  currentEventTime: number | undefined,
  nowMs: number,
): boolean {
  if (!previous || previous.sig !== stateSig)
    return false
  if (isReplayDeviceStateStale(previous.eventTime, nowMs))
    return false
  // If the current record is newer than the retained one, require queue-transit
  // headroom so the older record cannot expire past the 10m stale-replay cutoff
  // while the newer record would still have persisted DEVICE_INFO.
  if (typeof previous.eventTime === 'number'
    && (currentEventTime === undefined || currentEventTime > previous.eventTime)
    && nowMs - previous.eventTime > COALESCING_FRESH_DEVICE_MAX_AGE_MS) {
    return false
  }
  return true
}

function recordPersistsDeviceState(record: SnippetEdgeStatRecord, nowMs: number): boolean {
  if (isReplayDeviceStateStale(record.t, nowMs))
    return false
  return !(record.e === 'updates' && record.n === 'builtin')
}

function trackCoalescableState(
  record: SnippetEdgeStatRecord,
  body: Record<string, unknown>,
  id: { deviceKey: string, mauKey: string },
  lastDeviceState: Map<string, TrackedDeviceState>,
  seenDeviceMau: Set<string>,
  nowMs: number,
): void {
  if (record.e === 'updates')
    seenDeviceMau.add(id.mauKey)
  if (recordPersistsDeviceState(record, nowMs))
    lastDeviceState.set(id.deviceKey, { sig: persistedDeviceStateSignature(body, record.country), eventTime: record.t })
}

function invalidateDeviceStatesFromBatch(
  events: unknown[],
  lastDeviceState: Map<string, TrackedDeviceState>,
): void {
  for (const item of events) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const id = recordDeviceIdentity(item as Record<string, unknown>)
      if (id)
        lastDeviceState.delete(id.deviceKey)
    }
  }
}

function manifestFileFailBudgetKey(record: SnippetEdgeStatRecord, body: Record<string, unknown>): string | null {
  if (record.e !== 'stats' || body.action !== 'download_manifest_file_fail')
    return null
  const appId = stringField(body, 'app_id')
  const deviceId = stringField(body, 'device_id').toLowerCase()
  const versionName = stringField(body, 'version_name')
  if (!appId || !deviceId || !versionName)
    return null
  const colonIdx = versionName.indexOf(':')
  const bundleVersion = colonIdx > 0 ? versionName.slice(0, colonIdx) : versionName
  return `${appId}\0${deviceId}\0${bundleVersion}`
}

function isRedundantCoalescableRecord(
  record: SnippetEdgeStatRecord,
  id: { deviceKey: string, mauKey: string },
  stateSig: string,
  lastDeviceState: Map<string, TrackedDeviceState>,
  seenDeviceMau: Set<string>,
  nowMs: number,
): boolean {
  if (record.e === 'channel_self')
    return canSuppressDeviceState(lastDeviceState.get(id.deviceKey), stateSig, record.t, nowMs)
  if (!recordPersistsDeviceState(record, nowMs))
    return seenDeviceMau.has(id.mauKey)
  return canSuppressDeviceState(lastDeviceState.get(id.deviceKey), stateSig, record.t, nowMs)
    && seenDeviceMau.has(id.mauKey)
}

function allowManifestFailRecord(
  record: SnippetEdgeStatRecord,
  body: Record<string, unknown>,
  manifestFailCounts: Map<string, number>,
): boolean {
  const failKey = manifestFileFailBudgetKey(record, body)
  if (failKey === null)
    return true
  const count = manifestFailCounts.get(failKey) ?? 0
  if (count >= MAX_MANIFEST_FILE_FAIL_PER_FILE)
    return false
  manifestFailCounts.set(failKey, count + 1)
  return true
}

function shouldKeepCoalescableRecord(
  record: SnippetEdgeStatRecord,
  body: Record<string, unknown>,
  id: { deviceKey: string, mauKey: string } | null,
  lastDeviceState: Map<string, TrackedDeviceState>,
  seenDeviceMau: Set<string>,
  nowMs: number,
): boolean {
  if (!id || !isValidCoalescableBody(record, body)) {
    if (id)
      lastDeviceState.delete(id.deviceKey)
    return true
  }
  const stateSig = persistedDeviceStateSignature(body, record.country)
  if (isRedundantCoalescableRecord(record, id, stateSig, lastDeviceState, seenDeviceMau, nowMs))
    return false
  trackCoalescableState(record, body, id, lastDeviceState, seenDeviceMau, nowMs)
  return true
}

/**
 * Stateful deterministic per-file filter used while chunking Logpush records:
 * - Coalesces validated duplicate `channel_self` and unblocked `updates`
 *   (`noNew`/`builtin`) records that would produce no new DEVICE_INFO state
 *   (accounting for the 10m stale-replay cutoff) and no new DEVICE_USAGE MAU key.
 * - Any intervening `/stats` record, batch, blocked `/updates` record, or
 *   schema-invalid record is never used to suppress later writes and clears
 *   cached DEVICE_INFO state so state transitions and rollbacks are preserved.
 * - Caps `download_manifest_file_fail` bursts to 3 files per
 *   `(app_id, device_id, bundleVersion)` per pass.
 */
function createSnippetEdgeRecordFilter(
  nowMs = Date.now(),
  isDebugDeviceKey?: (deviceKey: string) => boolean,
): (record: SnippetEdgeStatRecord, setParsed?: (parsed: unknown) => void) => boolean {
  const lastDeviceState = new Map<string, TrackedDeviceState>()
  const seenDeviceMau = new Set<string>()
  const manifestFailCounts = new Map<string, number>()
  return (record: SnippetEdgeStatRecord, setParsed?: (parsed: unknown) => void) => {
    const parsed = parseJsonSafe(record.b)
    setParsed?.(parsed)
    if (Array.isArray(parsed)) {
      invalidateDeviceStatesFromBatch(parsed, lastDeviceState)
      return true
    }
    if (!parsed || typeof parsed !== 'object')
      return true
    const body = parsed as Record<string, unknown>
    const id = recordDeviceIdentity(body)
    if (id && isDebugDeviceKey?.(id.deviceKey)) {
      lastDeviceState.delete(id.deviceKey)
      return true
    }
    if (isCoalescableRecord(record))
      return shouldKeepCoalescableRecord(record, body, id, lastDeviceState, seenDeviceMau, nowMs)
    if (!allowManifestFailRecord(record, body, manifestFailCounts))
      return false
    // Non-coalescable records (/stats, blocked /updates) never populate
    // suppression state (they may fail validation, skip DEVICE_INFO, or take
    // cancelled/on-prem paths) and invalidate cached DEVICE_INFO state.
    if (id)
      lastDeviceState.delete(id.deviceKey)
    return true
  }
}

export function coalesceSnippetEdgeLogpushRecords(
  records: SnippetEdgeStatRecord[],
  nowMs = Date.now(),
  isDebugDeviceKey?: (deviceKey: string) => boolean,
): SnippetEdgeStatRecord[] {
  const keep = createSnippetEdgeRecordFilter(nowMs, isDebugDeviceKey)
  return records.filter(record => keep(record))
}

const utf8 = new TextEncoder()

/** Exact UTF-8 byte length matching WHATWG TextEncoder (lone surrogates count as 3 bytes U+FFFD). */
function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    }
    else if (code < 0x800) {
      bytes += 2
    }
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4
        i++
      }
      else {
        bytes += 3
      }
    }
    else {
      bytes += 3
    }
  }
  return bytes
}

/** Queue limits count UTF-8 bytes: a JS string length undercounts non-ASCII text up to 3x. */
export function recordSize(record: SnippetEdgeStatRecord) {
  return utf8ByteLength(JSON.stringify(record))
}

function defaultEstimateChunkPoints(record: SnippetEdgeStatRecord, parsedBody?: unknown): number {
  return estimateSnippetEdgeRecordPoints(record, undefined, parsedBody)
}

/**
 * Groups records into chunks under the Analytics Engine and queue message
 * limits, closing a chunk at `maxBytes`. `ends[i]` is the index in `records`
 * right after chunk i (records too big for any chunk are skipped but counted),
 * so file progress can be kept in records whatever the chunk size.
 * Also returns `serializedChunks` (`[record0,record1,...]`) built from each
 * record's single JSON serialization so gzip packing avoids re-stringifying.
 */
export function chunkSnippetEdgeRecordsWithEnds(
  records: SnippetEdgeStatRecord[],
  maxBytes = MAX_BYTES_PER_CHUNK,
  shouldKeep?: (record: SnippetEdgeStatRecord, setParsed?: (parsed: unknown) => void) => boolean,
  estimatePoints: (record: SnippetEdgeStatRecord, parsedBody?: unknown) => number = defaultEstimateChunkPoints,
) {
  const chunks: SnippetEdgeStatRecord[][] = []
  const serializedChunks: string[] = []
  const ends: number[] = []
  let current: SnippetEdgeStatRecord[] = []
  let currentSerialized: string[] = []
  let points = 0
  let bytes = 0
  let parsedBody: unknown
  const setParsed = (parsed: unknown) => {
    parsedBody = parsed
  }
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!
    parsedBody = undefined
    if (shouldKeep && !shouldKeep(record, setParsed))
      continue
    const recordPoints = estimatePoints(record, parsedBody)
    // A record bigger than a whole chunk cannot be replayed within the limits.
    if (recordPoints > MAX_POINTS_PER_CHUNK)
      continue
    const serialized = JSON.stringify(record)
    const size = utf8ByteLength(serialized)
    if (size > MAX_BYTES_PER_CHUNK)
      continue
    if (current.length > 0 && (points + recordPoints > MAX_POINTS_PER_CHUNK || bytes + size > maxBytes)) {
      chunks.push(current)
      serializedChunks.push(`[${currentSerialized.join(',')}]`)
      ends.push(index)
      current = []
      currentSerialized = []
      points = 0
      bytes = 0
    }
    current.push(record)
    currentSerialized.push(serialized)
    points += recordPoints
    bytes += size
  }
  if (current.length > 0) {
    chunks.push(current)
    serializedChunks.push(`[${currentSerialized.join(',')}]`)
    ends.push(records.length)
  }
  else if (ends.length > 0) {
    ends[ends.length - 1] = records.length
  }
  return { chunks, ends, serializedChunks }
}

/** Groups records into replay messages under the Analytics Engine and queue message limits. */
export function chunkSnippetEdgeRecords(records: Iterable<SnippetEdgeStatRecord>, maxBytes = MAX_BYTES_PER_CHUNK) {
  return chunkSnippetEdgeRecordsWithEnds([...records], maxBytes).chunks
}

/** Splits replay messages into sendBatch calls (100 messages, 256 KB). */
export function groupForSendBatch(chunks: SnippetEdgeStatRecord[][]) {
  const groups: SnippetEdgeStatRecord[][][] = []
  let current: SnippetEdgeStatRecord[][] = []
  let bytes = 0
  for (const chunk of chunks) {
    const size = utf8.encode(JSON.stringify({ snippetEdgeStats: chunk })).byteLength
    if (current.length > 0 && (current.length >= MAX_MESSAGES_PER_SEND || bytes + size > MAX_BYTES_PER_SEND)) {
      groups.push(current)
      current = []
      bytes = 0
    }
    current.push(chunk)
    bytes += size
  }
  if (current.length > 0)
    groups.push(current)
  return groups
}

export interface SnippetEdgeReplayMessage {
  snippetEdgeStats: SnippetEdgeStatRecord[]
  /** Replays already done for these records (absent on the first one). */
  attempt?: number
}

export function isSnippetEdgeReplayMessage(body: unknown): body is SnippetEdgeReplayMessage {
  return Boolean(body && typeof body === 'object' && Array.isArray((body as SnippetEdgeReplayMessage).snippetEdgeStats))
}

/**
 * Many replay chunks in one queue message (sent with contentType v8): each
 * entry is the gzipped JSON of one chunk (SnippetEdgeStatRecord[]).
 */
export interface SnippetEdgePackedReplayMessage {
  snippetEdgeStatsPacked: Uint8Array[]
  /** Failed relays per part, aligned with snippetEdgeStatsPacked (absent on the first send). */
  attempts?: number[]
}

export function isSnippetEdgePackedReplayMessage(body: unknown): body is SnippetEdgePackedReplayMessage {
  return Boolean(body && typeof body === 'object'
    && Array.isArray((body as SnippetEdgePackedReplayMessage).snippetEdgeStatsPacked)
    && (body as SnippetEdgePackedReplayMessage).snippetEdgeStatsPacked.every(part => part instanceof Uint8Array))
}

/**
 * One raw gzipped chunk of a packed replay message, relayed as-is to
 * PLACED_SELF (`/snippet_edge_stats/consume`) so the consumer never gunzips
 * or JSON-parses chunks only to re-stringify them over IPC.
 */
export interface SnippetEdgeGzipChunkMessage {
  snippetEdgeStatsGzipChunk: Uint8Array
}

export function isSnippetEdgeGzipChunkMessage(body: unknown): body is SnippetEdgeGzipChunkMessage {
  return Boolean(body && typeof body === 'object'
    && (body as SnippetEdgeGzipChunkMessage).snippetEdgeStatsGzipChunk instanceof Uint8Array)
}

export class SnippetEdgeCorruptChunkError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SnippetEdgeCorruptChunkError'
  }
}

async function pipeBytes(bytes: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>) {
  const stream = new Response(bytes as unknown as BodyInit).body!.pipeThrough(transform as any)
  return new Response(stream as unknown as BodyInit)
}

async function packSerializedSnippetEdgeChunk(serializedChunk: string) {
  const response = await pipeBytes(utf8.encode(serializedChunk), new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
  return new Uint8Array(await response.arrayBuffer())
}

export async function packSnippetEdgeChunk(chunk: SnippetEdgeStatRecord[]) {
  return packSerializedSnippetEdgeChunk(JSON.stringify(chunk))
}

export async function unpackSnippetEdgeChunk(packed: Uint8Array): Promise<SnippetEdgeStatRecord[]> {
  const response = await pipeBytes(packed, new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
  const parsed = JSON.parse(await response.text()) as unknown
  if (!Array.isArray(parsed))
    throw new Error('Packed snippet edge stats chunk is not an array')
  return parsed as SnippetEdgeStatRecord[]
}

/** Gzipped chunks -> packed messages, each under one 64 KB billing unit and the relay limit. */
export function groupPackedChunks(packed: Uint8Array[]) {
  const messages: Uint8Array[][] = []
  let current: Uint8Array[] = []
  let bytes = 0
  for (const part of packed) {
    if (current.length > 0 && (current.length >= MAX_CHUNKS_PER_PACKED || bytes + part.byteLength > MAX_PACKED_BYTES)) {
      messages.push(current)
      current = []
      bytes = 0
    }
    current.push(part)
    bytes += part.byteLength
  }
  if (current.length > 0)
    messages.push(current)
  return messages
}

/** Packed messages -> sendBatch calls (100 messages, 256 KB). */
export function groupPackedForSendBatch(messages: Uint8Array[][]) {
  const groups: Uint8Array[][][] = []
  let current: Uint8Array[][] = []
  let bytes = 0
  for (const message of messages) {
    const size = message.reduce((total, part) => total + part.byteLength + 16, 16)
    if (current.length > 0 && (current.length >= MAX_MESSAGES_PER_SEND || bytes + size > MAX_BYTES_PER_SEND)) {
      groups.push(current)
      current = []
      bytes = 0
    }
    current.push(message)
    bytes += size
  }
  if (current.length > 0)
    groups.push(current)
  return groups
}

function packedSendRequest(parts: Uint8Array[], attempts?: number[]) {
  const body: SnippetEdgePackedReplayMessage = { snippetEdgeStatsPacked: parts, ...(attempts?.some(Boolean) ? { attempts } : {}) }
  return { body, contentType: 'v8' as const }
}

/**
 * Rest of a Logpush file whose sendBatch failed part way: resume from record
 * `fromRecord` of the file (parsing is deterministic). `fromGroup` is the
 * format of earlier deploys: a group of groupForSendBatch over 100 KB chunks,
 * converted to the record after it.
 */
export interface SnippetEdgeFileResumeMessage {
  snippetEdgeStatsFile: string
  fromRecord?: number
  fromGroup?: number
}

export function isSnippetEdgeFileResumeMessage(body: unknown): body is SnippetEdgeFileResumeMessage {
  if (!body || typeof body !== 'object' || typeof (body as SnippetEdgeFileResumeMessage).snippetEdgeStatsFile !== 'string')
    return false
  const { fromRecord, fromGroup } = body as SnippetEdgeFileResumeMessage
  return Number.isInteger(fromRecord) || Number.isInteger(fromGroup)
}

/** Records covered by the first `group` legacy sendBatch groups (earlier deploys counted progress in groups). */
export function recordIndexOfLegacyGroup(records: SnippetEdgeStatRecord[], group: number) {
  if (group <= 0)
    return 0
  const { chunks, ends } = chunkSnippetEdgeRecordsWithEnds(records, MAX_BYTES_PER_CHUNK, undefined, estimateLegacyRecordPoints)
  const sentChunks = groupForSendBatch(chunks).slice(0, group).reduce((total, current) => total + current.length, 0)
  return sentChunks > 0 ? ends[sentChunks - 1]! : 0
}

/** R2 event notification body (object-create on the Logpush bucket). */
export function getR2NotificationObjectKey(body: unknown): string | null {
  if (!body || typeof body !== 'object')
    return null
  const { action, object } = body as { action?: unknown, object?: { key?: unknown } }
  if (action !== undefined && (typeof action !== 'string' || (!action.startsWith('PutObject') && !action.startsWith('CompleteMultipartUpload') && !action.startsWith('CopyObject'))))
    return null
  return typeof object?.key === 'string' ? object.key : null
}

export function buildReplayRequest(record: SnippetEdgeStatRecord) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (record.ip)
    headers.set('cf-connecting-ip', record.ip)
  // Stats read the device country and network from request.cf: workerd takes it from the init.
  const cf = { country: record.country, asn: record.asn, colo: record.colo }
  const request = new Request(`https://plugin.capgo.app/${record.e}`, {
    // The snippet answers the get channel request (PUT) of /channel_self only.
    method: record.e === 'channel_self' ? 'PUT' : 'POST',
    headers,
    body: record.b,
    cf,
  } as RequestInit)
  if ((request as { cf?: unknown }).cf === undefined)
    Object.defineProperty(request, 'cf', { value: cf, configurable: true })
  const replay: SnippetEdgeReplay = record.e === 'updates'
    ? {
        endpoint: 'updates',
        updates: {
          versionName: record.n!,
          ...(isSnippetBlockedAction(record.a) ? { action: record.a } : {}),
          ...(record.k === 'offer' ? { kind: 'offer' as const, ...(record.ci !== undefined && record.cn ? { channelId: record.ci, channelName: record.cn } : {}) } : {}),
        },
        eventTime: record.t,
      }
    : { endpoint: record.e, eventTime: record.t }
  markSnippetEdgeReplay(request, replay)
  return request
}

type FetchHandler = (request: Request) => Response | Promise<Response>

/** Events the handler refused: a 4xx, an error body, or non-ok results of a batch. */
async function countRejected(response: Response) {
  if (response.status >= 400)
    return 1
  const body = await response.json().catch(() => null) as { error?: unknown, results?: { status?: string }[] } | null
  if (body?.error)
    return 1
  return Array.isArray(body?.results) ? body.results.filter(result => result?.status !== 'ok').length : 0
}

/**
 * Replays one chunk through the plugin app. Returns the records that failed
 * (5xx or a throw: worth another attempt) and counts what the handler
 * rejected (a client error a retry would not change).
 */
export async function replaySnippetEdgeRecords(records: SnippetEdgeStatRecord[], fetchHandler: FetchHandler) {
  const failed: SnippetEdgeStatRecord[] = []
  let rejected = 0
  let next = 0
  async function worker() {
    while (next < records.length) {
      const record = records[next++]!
      try {
        const response = await fetchHandler(buildReplayRequest(record))
        if (response.status >= 500) {
          failed.push(record)
          await response.body?.cancel()
          continue
        }
        // Await first: `rejected += await` would add to a stale value read by another worker.
        const count = await countRejected(response)
        rejected += count
      }
      catch {
        failed.push(record)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(REPLAY_CONCURRENCY, records.length) }, worker))
  return { replayed: records.length - failed.length, failed, rejected }
}

export interface SnippetEdgeStatsEnv {
  SNIPPET_EDGE_STATS_LOGS?: R2Bucket
  SNIPPET_EDGE_STATS_REPLAY?: Queue
  PLUGIN_STATE_POINTERS?: R2Bucket
  APP_LOG_EXTERNAL?: AnalyticsEngineDataset
  /** Service binding to this same worker: its fetch handler runs placed (relaySnippetEdgeStatsMessage). */
  PLACED_SELF?: Fetcher
  API_SECRET?: string
}

/** Route of the plugin worker that consumes a relayed queue message (relaySnippetEdgeStatsMessage). */
export const SNIPPET_EDGE_STATS_CONSUME_PATH = '/snippet_edge_stats/consume'
export const SNIPPET_EDGE_REPLAY_ENCODING_HEADER = 'x-capgo-replay-encoding'
export const SNIPPET_EDGE_REPLAY_GZIP_CHUNK_ENCODING = 'gzip-chunk'
export const SNIPPET_EDGE_INVALID_GZIP_CHUNK_ERROR = 'invalid_gzip_chunk'
export const SNIPPET_EDGE_FILES_QUEUE = 'capgo-snippet-edge-stats-files'
export const SNIPPET_EDGE_REPLAY_QUEUE = 'capgo-snippet-edge-stats-replay'
/** Cloudflare Queues delivers 1 initial attempt + max_retries retries (cloudflare.config.ts: files=3, replay=2). */
export const SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS = 4
export const SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS = 3

const TRANSIENT_SNIPPET_EDGE_IO_FRAGMENTS = [
  'network connection lost',
  'internal error; reference',
  'connection reset',
  'socket hang up',
]
const TRANSIENT_IO_RETRY_DELAY_MS = 50

export function snippetEdgeQueueMaxAttempts(queueName: string | undefined): number {
  if (queueName === SNIPPET_EDGE_FILES_QUEUE)
    return SNIPPET_EDGE_FILES_QUEUE_MAX_ATTEMPTS
  if (queueName === SNIPPET_EDGE_REPLAY_QUEUE)
    return SNIPPET_EDGE_REPLAY_QUEUE_MAX_ATTEMPTS
  return 1
}

export function isTransientSnippetEdgeIoError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > 4)
    return false
  const candidate = error as { retryable?: unknown, overloaded?: unknown, message?: unknown, cause?: unknown }
  if (candidate.retryable === true || candidate.overloaded === true)
    return true
  if (typeof candidate.message === 'string') {
    const normalized = candidate.message.toLowerCase()
    if (TRANSIENT_SNIPPET_EDGE_IO_FRAGMENTS.some(fragment => normalized.includes(fragment)))
      return true
  }
  return candidate.cause !== undefined && candidate.cause !== error && isTransientSnippetEdgeIoError(candidate.cause, depth + 1)
}

async function retryTransientSnippetEdgeIo<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  }
  catch (error) {
    if (!isTransientSnippetEdgeIoError(error))
      throw error
    await new Promise(resolve => setTimeout(resolve, TRANSIENT_IO_RETRY_DELAY_MS))
    return operation()
  }
}

export interface SnippetEdgeQueueRelayMetadata {
  queueName: string
  msgId: string
  readCount: number
  maxReads: number
}

/**
 * Hands one queue message to this worker's placed fetch handler and waits for
 * it. Placement moves fetch handlers only: queue invocations run wherever
 * Cloudflare schedules them (US data centers for the EU worker), far from the
 * replica the replayed /stats requests read. A fetch through a service binding
 * to the same worker runs in its placement data center, where
 * SNIPPET_EDGE_STATS_CONSUME_PATH runs handleSnippetEdgeStatsMessage. Throws
 * when the message must be retried.
 */
export async function relaySnippetEdgeStatsMessage(
  env: SnippetEdgeStatsEnv,
  requestId: string,
  body: unknown,
  metadata?: SnippetEdgeQueueRelayMetadata,
) {
  if (!env.PLACED_SELF || !env.API_SECRET)
    throw new Error('Relaying snippet edge stats needs PLACED_SELF and API_SECRET')
  if (isSnippetEdgeGzipChunkMessage(body)) {
    const headers: Record<string, string> = {
      'apisecret': env.API_SECRET,
      'content-type': 'application/octet-stream',
      [SNIPPET_EDGE_REPLAY_ENCODING_HEADER]: SNIPPET_EDGE_REPLAY_GZIP_CHUNK_ENCODING,
      'x-capgo-queue-msg-id': metadata?.msgId ?? requestId,
    }
    if (metadata) {
      headers['x-capgo-queue-name'] = metadata.queueName
      headers['x-capgo-queue-read-count'] = String(metadata.readCount)
      headers['x-capgo-queue-max-reads'] = String(metadata.maxReads)
    }
    const response = await env.PLACED_SELF.fetch(`https://plugin.capgo.app${SNIPPET_EDGE_STATS_CONSUME_PATH}`, {
      method: 'POST',
      headers,
      body: body.snippetEdgeStatsGzipChunk,
    })
    if (response.ok) {
      await response.body?.cancel()
      return
    }
    if (response.status === 400) {
      const errorBody = await response.json().catch(() => null) as { error?: unknown } | null
      if (errorBody?.error === SNIPPET_EDGE_INVALID_GZIP_CHUNK_ERROR)
        throw new SnippetEdgeCorruptChunkError('Snippet edge stats relay rejected corrupt gzip chunk (HTTP 400)')
      throw new Error(`Snippet edge stats relay answered HTTP ${response.status}`)
    }
    await response.body?.cancel()
    throw new Error(`Snippet edge stats relay answered HTTP ${response.status}`)
  }
  const headers: Record<string, string> = {
    'apisecret': env.API_SECRET,
    'content-type': 'application/json',
  }
  if (metadata) {
    headers['x-capgo-queue-name'] = metadata.queueName
    headers['x-capgo-queue-msg-id'] = metadata.msgId
    headers['x-capgo-queue-read-count'] = String(metadata.readCount)
    headers['x-capgo-queue-max-reads'] = String(metadata.maxReads)
  }
  const response = await env.PLACED_SELF.fetch(`https://plugin.capgo.app${SNIPPET_EDGE_STATS_CONSUME_PATH}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ id: requestId, body }),
  })
  await response.body?.cancel()
  if (!response.ok)
    throw new Error(`Snippet edge stats relay answered HTTP ${response.status}`)
}

/** Delay before failed records are replayed again, or a failed file send resumes. */
const REPLAY_RETRY_DELAY_SECONDS = 60

function snippetEdgeFileProgressKey(logKey: string) {
  return `.snippet-edge-progress/${logKey}`
}

/** Records of the file already queued: `recordsSent`, or `groupsSent` written by earlier deploys. */
async function readSnippetEdgeFileProgress(env: SnippetEdgeStatsEnv, logKey: string, records: SnippetEdgeStatRecord[]) {
  const text = await retryTransientSnippetEdgeIo(async () => {
    const object = await env.SNIPPET_EDGE_STATS_LOGS!.get(snippetEdgeFileProgressKey(logKey))
    if (!object)
      return null
    return await object.text()
  })
  if (text === null)
    return { record: 0, found: false }
  try {
    const parsed = JSON.parse(text) as { recordsSent?: number, groupsSent?: number }
    if (typeof parsed.recordsSent === 'number' && parsed.recordsSent > 0)
      return { record: parsed.recordsSent, found: true }
    const record = typeof parsed.groupsSent === 'number' && parsed.groupsSent > 0 ? recordIndexOfLegacyGroup(records, parsed.groupsSent) : 0
    return { record, found: true }
  }
  catch {
    return { record: 0, found: true }
  }
}

async function writeSnippetEdgeFileProgress(env: SnippetEdgeStatsEnv, logKey: string, recordsSent: number) {
  await env.SNIPPET_EDGE_STATS_LOGS!.put(snippetEdgeFileProgressKey(logKey), JSON.stringify({ recordsSent }))
}

async function deleteSnippetEdgeFileProgress(env: SnippetEdgeStatsEnv, logKey: string) {
  await env.SNIPPET_EDGE_STATS_LOGS!.delete(snippetEdgeFileProgressKey(logKey)).catch(() => undefined)
}

async function moveSnippetEdgeLogToDeadLetter(env: SnippetEdgeStatsEnv, key: string) {
  const bucket = env.SNIPPET_EDGE_STATS_LOGS!
  const deadKey = `${SNIPPET_EDGE_DEAD_PREFIX}${key}`
  if (!await bucket.head(deadKey)) {
    const object = await bucket.get(key)
    if (object) {
      const body = await object.arrayBuffer()
      await bucket.put(deadKey, body, { httpMetadata: object.httpMetadata, customMetadata: object.customMetadata })
    }
  }
  await bucket.delete(key).catch(() => undefined)
  await deleteSnippetEdgeFileProgress(env, key)
}

export interface SnippetEdgeEnqueueResult {
  missing?: boolean
  skipped?: boolean
  poison?: boolean
  records: number
  chunks: number
  /** Replay queue messages written (each packs many chunks). */
  messages?: number
  invalid: number
  /** Aggregated on-prem Analytics Engine data points written for cached edge hits. */
  onPremPoints?: number
  /** Total cached on-prem events represented by `onPremPoints`. */
  onPremEvents?: number
  resumeFromRecord?: number
  error?: string
}

async function readSnippetEdgeLogpushRecords(
  env: SnippetEdgeStatsEnv,
  key: string,
  stats: LogpushReadStats,
  onPremTotals: Map<string, OnPremAggregateEntry>,
): Promise<
  { missing: true, records: SnippetEdgeStatRecord[], poison?: false, error?: undefined }
  | { missing: false, records: SnippetEdgeStatRecord[], poison?: false, error?: undefined }
  | { missing: false, records: null, poison: true, error: string }
> {
  const initialInvalid = stats.invalid
  try {
    return await retryTransientSnippetEdgeIo(async () => {
      stats.invalid = initialInvalid
      onPremTotals.clear()
      const object = await env.SNIPPET_EDGE_STATS_LOGS!.get(key)
      if (!object)
        return { missing: true as const, records: [] as SnippetEdgeStatRecord[] }
      const records: SnippetEdgeStatRecord[] = []
      for await (const record of readLogpushRecords(object.body as unknown as ReadableStream<Uint8Array>, stats, onPremTotals))
        records.push(record)
      return { missing: false as const, records }
    })
  }
  catch (error) {
    if (!isLogpushDecodePoisonError(error))
      throw error
    const reason = error instanceof Error ? error.message : String(error)
    cloudlog({ message: 'snippet edge stats logpush poison', key, error: reason })
    await moveSnippetEdgeLogToDeadLetter(env, key)
    return { missing: false, records: null, poison: true, error: reason }
  }
}

export async function enqueueSnippetEdgeStatsFile(env: SnippetEdgeStatsEnv, key: string, resume: { fromRecord?: number, fromGroup?: number } = {}): Promise<SnippetEdgeEnqueueResult> {
  if (!env.SNIPPET_EDGE_STATS_LOGS || !env.SNIPPET_EDGE_STATS_REPLAY)
    throw new Error('Snippet edge stats bindings are missing')
  if (!isSnippetEdgeStatsLogKey(key))
    return { skipped: true, records: 0, chunks: 0, invalid: 0 }
  const stats = { invalid: 0 }
  const onPremTotals = new Map<string, OnPremAggregateEntry>()
  const read = await readSnippetEdgeLogpushRecords(env, key, stats, onPremTotals)
  if (read.missing)
    return { missing: true, records: 0, chunks: 0, invalid: 0 }
  if (read.records === null)
    return { poison: true, records: 0, chunks: 0, invalid: stats.invalid, error: read.error }
  const records = read.records
  const requested = resume.fromRecord ?? recordIndexOfLegacyGroup(records, resume.fromGroup ?? 0)
  const progress = await readSnippetEdgeFileProgress(env, key, records)
  const startRecord = Math.max(requested, progress.record)
  const activeDebugDevices = await getActiveAppLogDebugDeviceKeys(env)
  const isDebugDeviceKey = activeDebugDevices.size > 0
    ? (deviceKey: string) => activeDebugDevices.has(deviceKey)
    : undefined
  const { ends, serializedChunks } = chunkSnippetEdgeRecordsWithEnds(
    startRecord > 0 ? records.slice(startRecord) : records,
    MAX_RAW_BYTES_PER_PACKED_CHUNK,
    createSnippetEdgeRecordFilter(Date.now(), isDebugDeviceKey),
    isDebugDeviceKey
      ? (record, parsedBody) => estimateSnippetEdgeRecordPoints(record, isDebugDeviceKey, parsedBody)
      : defaultEstimateChunkPoints,
  )
  const packed = await Promise.all(serializedChunks.map(packSerializedSnippetEdgeChunk))
  const groups = groupPackedForSendBatch(groupPackedChunks(packed))
  let sentChunks = 0
  let messages = 0
  let progressExists = progress.found
  const sentRecords = () => startRecord + (sentChunks > 0 ? ends[sentChunks - 1]! : 0)
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index]!
    try {
      await env.SNIPPET_EDGE_STATS_REPLAY.sendBatch(group.map(parts => packedSendRequest(parts)))
      sentChunks += group.reduce((total, parts) => total + parts.length, 0)
      messages += group.length
      if (index < groups.length - 1) {
        await writeSnippetEdgeFileProgress(env, key, sentRecords())
        progressExists = true
      }
    }
    catch (error) {
      const resumeMessage: SnippetEdgeFileResumeMessage = { snippetEdgeStatsFile: key, fromRecord: sentRecords() }
      await retryTransientSnippetEdgeIo(() => env.SNIPPET_EDGE_STATS_REPLAY!.send(resumeMessage, { delaySeconds: REPLAY_RETRY_DELAY_SECONDS }))
      return { missing: false, records: records.length, chunks: serializedChunks.length, messages, invalid: stats.invalid, resumeFromRecord: sentRecords(), error: String(error) }
    }
  }
  let onPremPoints = 0
  let onPremEvents = 0
  if (env.APP_LOG_EXTERNAL && onPremTotals.size > 0) {
    const points = buildOnPremExternalDataPoints(onPremTotals)
    for (const point of points) {
      if (!writeAnalyticsDataPoint(env.APP_LOG_EXTERNAL, point, { source: 'APP_LOG_EXTERNAL_snippet_replay' }))
        throw new Error('snippet_edge_onprem_aggregate_write_failed')
      onPremPoints += 1
      onPremEvents += point.doubles?.[1] ?? 0
    }
  }
  if (progressExists)
    await deleteSnippetEdgeFileProgress(env, key)
  await env.SNIPPET_EDGE_STATS_LOGS.delete(key).catch(() => undefined)
  return { missing: false, records: records.length, chunks: serializedChunks.length, messages, invalid: stats.invalid, onPremPoints, onPremEvents }
}

/**
 * One message of either queue: an R2 notification (new Logpush file), the
 * rest of a file, or a chunk to replay. Throws only when the message itself
 * must be retried.
 */
export async function handleSnippetEdgeStatsMessage(env: SnippetEdgeStatsEnv, requestId: string, body: unknown, fetchHandler: FetchHandler): Promise<void> {
  // Normally unpacked by queue() first (consumeSnippetEdgeStatsMessage); handled here too when in process.
  if (isSnippetEdgePackedReplayMessage(body)) {
    await consumeSnippetEdgeStatsMessage(env, requestId, body, (id, chunk) => handleSnippetEdgeStatsMessage(env, id, chunk, fetchHandler))
    return
  }
  if (isSnippetEdgeGzipChunkMessage(body)) {
    let records: SnippetEdgeStatRecord[]
    try {
      records = await unpackSnippetEdgeChunk(body.snippetEdgeStatsGzipChunk)
    }
    catch (error) {
      throw new SnippetEdgeCorruptChunkError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      )
    }
    await handleReplayMessage(env, requestId, { snippetEdgeStats: records }, fetchHandler)
    return
  }
  if (isSnippetEdgeReplayMessage(body)) {
    await handleReplayMessage(env, requestId, body, fetchHandler)
    return
  }
  if (isSnippetEdgeFileResumeMessage(body)) {
    const result = await enqueueSnippetEdgeStatsFile(env, body.snippetEdgeStatsFile, { fromRecord: body.fromRecord, fromGroup: body.fromGroup })
    cloudlog({ requestId, message: 'snippet edge stats file resumed', key: body.snippetEdgeStatsFile, fromRecord: body.fromRecord, fromGroup: body.fromGroup, ...result })
    return
  }
  const key = getR2NotificationObjectKey(body)
  if (key) {
    const result = await enqueueSnippetEdgeStatsFile(env, key)
    cloudlog({ requestId, message: notificationLogMessage(result), key, ...result })
  }
}

async function handleReplayMessage(env: SnippetEdgeStatsEnv, requestId: string, body: SnippetEdgeReplayMessage, fetchHandler: FetchHandler) {
  const attempt = (body.attempt ?? 0) + 1
  const result = await replaySnippetEdgeRecords(body.snippetEdgeStats, fetchHandler)
  const retry = result.failed.length > 0 && attempt < MAX_REPLAY_ATTEMPTS
  // Only the failed records go back: a retry of the message would replay the others twice.
  if (retry) {
    const next: SnippetEdgeReplayMessage = { snippetEdgeStats: result.failed, attempt }
    await retryTransientSnippetEdgeIo(() => env.SNIPPET_EDGE_STATS_REPLAY!.send(next, { delaySeconds: REPLAY_RETRY_DELAY_SECONDS }))
  }
  if (result.failed.length > 0 || result.rejected > 0) {
    cloudlog({
      requestId,
      message: 'snippet edge stats replay failures',
      replayed: result.replayed,
      failed: result.failed.length,
      rejected: result.rejected,
      attempt,
      dropped: retry ? 0 : result.failed.length,
    })
  }
}

function notificationLogMessage(result: SnippetEdgeEnqueueResult) {
  if (result.skipped)
    return 'snippet edge stats ignored internal object'
  if (result.poison)
    return 'snippet edge stats poison file dropped'
  if (result.missing)
    return 'snippet edge stats file already replayed or expired'
  return 'snippet edge stats file queued'
}

export interface SnippetEdgeDeliveryRetryInfo {
  attempt: number
  maxAttempts: number
}

/**
 * Queue handler entry for one message of either queue. A packed message splits
 * its raw gzipped chunks and delivers each chunk on its own (its own placed
 * fetch invocation, so its own Analytics Engine budget and single gunzip/parse)
 * with bounded concurrency (`SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY`). When one
 * or more chunk deliveries fail transiently, the failed chunks still under
 * `MAX_REPLAY_ATTEMPTS` and any chunks not started because the first wave
 * failed completely are queued again as one packed message and the original
 * message is acked: retrying the whole message would replay the chunks already
 * delivered twice. Corrupt chunks (`SnippetEdgeCorruptChunkError`, HTTP 400
 * `invalid_gzip_chunk`) are dropped cleanly without retry. Throws only when
 * the message itself must be retried (any other message failing, or that
 * re-send failing).
 */
export async function consumeSnippetEdgeStatsMessage(
  env: SnippetEdgeStatsEnv,
  requestId: string,
  body: unknown,
  deliver: (requestId: string, body: unknown, retry?: SnippetEdgeDeliveryRetryInfo) => Promise<void>,
) {
  if (!isSnippetEdgePackedReplayMessage(body)) {
    await deliver(requestId, body)
    return
  }
  const parts = body.snippetEdgeStatsPacked
  const previousAttempts = body.attempts
  if (parts.length === 0)
    return

  const failed: Array<{ index: number, part: Uint8Array, attempt: number, error: unknown } | undefined> = Array.from({ length: parts.length })
  const unstarted: Array<{ index: number, part: Uint8Array, attempt: number } | undefined> = Array.from({ length: parts.length })
  const exhausted: Array<{ index: number, attempt: number, error: unknown }> = []
  let succeededCount = 0
  let retryableFailureCount = 0

  async function deliverOne(index: number) {
    const part = parts[index]!
    // Attempts are counted per chunk: only the chunk that failed spends one.
    const attempt = (previousAttempts?.[index] ?? 0) + 1
    try {
      const chunk: SnippetEdgeGzipChunkMessage = { snippetEdgeStatsGzipChunk: part }
      await deliver(`${requestId}:${index}`, chunk, { attempt, maxAttempts: MAX_REPLAY_ATTEMPTS })
      succeededCount++
    }
    catch (error) {
      if (error instanceof SnippetEdgeCorruptChunkError) {
        // Corrupt bytes fail every retry: drop this chunk only.
        cloudlog({ requestId, message: 'snippet edge stats packed chunk dropped', chunk: index, error })
        return
      }
      retryableFailureCount++
      if (attempt >= MAX_REPLAY_ATTEMPTS)
        exhausted.push({ index, attempt, error })
      else
        failed[index] = { index, part, attempt, error }
    }
  }

  // Run the first wave before deciding whether the relay is healthy: if zero
  // chunks succeed and at least one failed transiently, hold back later chunks
  // without burning their attempts; if at least one succeeds (or wave 1 only
  // dropped corrupt chunks), run all remaining chunks at bounded concurrency.
  const firstWaveEnd = Math.min(parts.length, SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY)
  let next = firstWaveEnd
  await Promise.all(Array.from({ length: firstWaveEnd }, (_, index) => deliverOne(index)))

  if ((succeededCount > 0 || retryableFailureCount === 0) && next < parts.length) {
    const workerCount = Math.min(SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY, parts.length - next)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (next < parts.length) {
        const index = next++
        await deliverOne(index)
      }
    }))
  }

  // If a wave-1 failure paused launching later chunks before any succeeded,
  // preserve those unstarted chunks with their previous attempt counts intact
  // while still advancing/dropping the chunks that were attempted.
  for (let index = next; index < parts.length; index++) {
    unstarted[index] = { index, part: parts[index]!, attempt: previousAttempts?.[index] ?? 0 }
  }

  for (const dropped of exhausted) {
    cloudlog({ requestId, message: 'snippet edge stats packed chunk dropped after relay failures', chunk: dropped.index, attempt: dropped.attempt, error: dropped.error })
  }

  const retryEntries: Array<{ index: number, part: Uint8Array, attempt: number, error?: unknown }> = []
  for (let index = 0; index < parts.length; index++) {
    const entry = failed[index] ?? unstarted[index]
    if (entry)
      retryEntries.push(entry)
  }
  if (retryEntries.length > 0) {
    const retryParts = retryEntries.map(entry => entry.part)
    const retryAttempts = retryEntries.map(entry => entry.attempt)
    const failedChunks = retryEntries.filter(entry => 'error' in entry).map(entry => entry.index)
    const first = retryEntries.find(entry => 'error' in entry) ?? retryEntries[0]!
    cloudlog({
      requestId,
      message: 'snippet edge stats packed chunk failed, queued again',
      chunk: first.index,
      failedChunks,
      remaining: retryParts.length,
      attempt: first.attempt,
      error: first.error,
    })
    const request = packedSendRequest(retryParts, retryAttempts)
    await retryTransientSnippetEdgeIo(() => env.SNIPPET_EDGE_STATS_REPLAY!.send(request.body, { contentType: request.contentType, delaySeconds: REPLAY_RETRY_DELAY_SECONDS }))
  }
}
