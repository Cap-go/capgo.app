import type { AnalyticsEngineDataset, MessageBatch, Queue, R2Bucket } from '@cloudflare/workers-types'
import { decodeTusUploadStorageKey, parseAppScopedAttachmentPath } from './attachmentPath.ts'
import { FILES_BANDWIDTH_READ_PREFIXES, parseFilesBandwidthCutover, replayCountsFileBandwidth } from './filesBandwidthCutover.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { getR2NotificationObjectKey, isLogpushDecodePoisonError, reopenLogpushByteStream } from './snippetEdgeReplay.ts'

/**
 * Bandwidth of bundle and manifest file downloads, counted from the zone's
 * HTTP request logs instead of the files worker request path.
 *
 * The files worker serves almost every read from the Workers cache (99.3% of
 * reads on 2026-11-26), so a count in its handler misses nearly all of them.
 * Counting from logs also keeps working once files are served without any
 * worker (R2 custom domain + CDN cache): it only needs the host, path,
 * `device_id` query, status and body bytes of each eyeball request.
 *
 *   zone Logpush (http_requests, file read paths, 200/206) -> R2
 *     -> R2 object-create notification -> capgo-files-bandwidth-files
 *     -> plugin worker (prod_eu) sums bytes per (app_id, device_id, UTC minute
 *        of the request) and splits them into chunks -> capgo-files-bandwidth-replay
 *     -> plugin worker writes each chunk to BANDWIDTH_USAGE (one invocation each)
 *
 * Setup: scripts/setup-files-bandwidth-logpush.ts. Cutover: only lines at or
 * after FILES_BANDWIDTH_LOGPUSH_FROM count here, and the files worker handler
 * counts only before it (filesBandwidthCutover.ts). Unset: nothing counts here.
 *
 * Event time: Analytics Engine stamps a point when it is written, so each
 * point also carries the UTC minute of its requests in double2, and the
 * bandwidth readers group on it (readBandwidthUsageCF). A replay that crosses
 * midnight or a billing cycle still bills the right day.
 *
 * Delivery is at least once and the writes are AT MOST ONCE per chunk:
 * - a chunk writes only after it creates `<DONE_PREFIX><sha256 of its request keys>`
 *   in R2 with a create-only put whose value is a token unique to this
 *   delivery attempt. A repeated message (queue retry, duplicate
 *   notification, resumed file) and a Logpush file pushed twice give the same
 *   key: any claim that already exists, whoever wrote it, means duplicate
 * - R2 and Analytics Engine cannot be written atomically, so the loss side is
 *   chosen over billing a download twice: when the put response is lost and
 *   the immediate re-read cannot show our token, the message is retried, the
 *   retry finds the claim and writes nothing. That chunk is lost, never
 *   counted twice
 * - chunking is deterministic (sorted sums), so a file always yields the same
 *   chunks
 * - a file is deleted once all its chunks are queued; a failed send resumes
 *   from the failed group, and progress in R2 keeps a retried files message
 *   from sending earlier groups again
 * The consumers need no database, so they run in the queue invocation (no
 * PLACED_SELF relay).
 */
export const FILES_BANDWIDTH_FILES_QUEUE = 'capgo-files-bandwidth-files'
export const FILES_BANDWIDTH_REPLAY_QUEUE = 'capgo-files-bandwidth-replay'
/** Logpush paths counted (filesBandwidthCutover.ts): the files worker read routes. */
export { FILES_BANDWIDTH_READ_PREFIXES }
/** Hosts of non-production files workers on the same zone: their usage is not billed. */
export const FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES = ['.preprod.capgo.app', '.dev.capgo.app', '.preprod.usecapgo.com', '.dev.usecapgo.com'] as const
/** Objects this pipeline writes next to the Logpush files: never read as logs. */
export const FILES_BANDWIDTH_PROGRESS_PREFIX = '.files-bandwidth-progress/'
export const FILES_BANDWIDTH_DONE_PREFIX = '.files-bandwidth-done/'
export const FILES_BANDWIDTH_DEAD_PREFIX = '.files-bandwidth-dead/'
/** Per replay message: Analytics Engine allows 250 data points per invocation. */
export const MAX_ENTRIES_PER_CHUNK = 200
/** Queue messages are limited to 128 KB (UTF-8 bytes of the serialized body). */
const MAX_BYTES_PER_CHUNK = 100_000
/** sendBatch: at most 100 messages and 256 KB per call. */
const MAX_MESSAGES_PER_SEND = 100
const MAX_BYTES_PER_SEND = 240_000
/** Bounds what a query string can put in a queue message and a data point. */
const MAX_ID_LENGTH = 128
const RESUME_DELAY_SECONDS = 60
/** AGENTS.md queue ceiling: after this many failed resumes the file goes to the queue's own retries and DLQ. */
const MAX_RESUME_ATTEMPTS = 5
/** Analytics Engine index limit (bytes, UTF-8). */
const MAX_INDEX_BYTES = 96
const indexEncoder = new TextEncoder()

/** An app ID Analytics Engine can index; a longer one would make writeDataPoint throw. */
export function isIndexableAppId(appId: string) {
  return indexEncoder.encode(appId).length <= MAX_INDEX_BYTES
}

export interface FilesBandwidthLine {
  appId: string
  deviceId: string
  bytes: number
  rayId: string
  /**
   * Identity of the request: RayID with the exact EdgeStartTimestamp, host and
   * path. A RayID alone can be shared by distinct requests; a row Logpush
   * delivers twice has all four equal.
   */
  requestKey: string
  /** EdgeStartTimestamp in unix ms. */
  eventMs: number
}

/** filesBandwidthLine.requestKey of a log row. */
export function logRowRequestKey(rayId: string, edgeStart: unknown, host: string, path: string) {
  return [rayId, String(edgeStart), host.toLowerCase(), path].join('|')
}

export interface FilesBandwidthParseOptions {
  /** Shared cutover (filesBandwidthCutover.ts); null: no line counts. */
  cutoverMs: number | null
  /** Rollback instant (FILES_BANDWIDTH_LOGPUSH_UNTIL); lines at or after it are the handler's. */
  untilMs?: number | null
}

export interface FilesBandwidthReadStats {
  lines: number
  counted: number
  bytes: number
  /** Lines that are not JSON or lack a field: their bytes are lost. */
  invalid: number
  /** Status, path, host or subrequest outside what is billed. */
  ignored: number
  /** Reads without a device_id (console downloads, CLI checks): never billed per device. */
  noDevice: number
  /** Same request (RayID, edge start, host and path) twice in one file. */
  duplicates: number
  /** Before the cutover: the files worker handler counted them. */
  beforeCutover: number
}

export function emptyFilesBandwidthReadStats(): FilesBandwidthReadStats {
  return { lines: 0, counted: 0, bytes: 0, invalid: 0, ignored: 0, noDevice: 0, duplicates: 0, beforeCutover: 0 }
}

function readPathFileId(path: string) {
  for (const prefix of FILES_BANDWIDTH_READ_PREFIXES) {
    if (path.startsWith(prefix))
      return path.slice(prefix.length)
  }
  return null
}

function decodeFileId(fileId: string) {
  try {
    return decodeURIComponent(fileId)
  }
  catch {
    return fileId
  }
}

/** `device_id` of a request URI (path and query, as Logpush writes ClientRequestURI). */
export function deviceIdOfRequestUri(uri: string) {
  const query = uri.indexOf('?')
  if (query === -1)
    return null
  const hash = uri.indexOf('#', query)
  const value = new URLSearchParams(uri.slice(query + 1, hash === -1 ? undefined : hash)).get('device_id')?.trim()
  return value && value.length <= MAX_ID_LENGTH ? value : null
}

function isExcludedHost(host: string) {
  const lower = host.toLowerCase()
  return FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES.some(suffix => lower.endsWith(suffix))
}

type ParseOutcome = 'invalid' | 'ignored' | 'noDevice' | 'beforeCutover'

function countOutcome(stats: FilesBandwidthReadStats | undefined, outcome: ParseOutcome) {
  if (stats)
    stats[outcome]++
  return null
}

function stringField(row: Record<string, unknown>, name: string): string {
  const value = row[name]
  return typeof value === 'string' ? value : ''
}

const EDGE_START_TOKEN = /"EdgeStartTimestamp"\s*:\s*"?(\d+)/

/**
 * The exact digits of EdgeStartTimestamp in the raw line. unixnano values
 * (~1.76e18) are above 2^53: JSON.parse rounds them to the nearest 256 ns, so
 * the parsed number cannot tell close requests apart. The request identity
 * takes the text; eventMs keeps the number (minute buckets need no more).
 */
export function edgeStartToken(line: string, parsed: unknown) {
  return EDGE_START_TOKEN.exec(line)?.[1] ?? String(parsed)
}

function parseLogRow(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>
  }
  catch {
    return null
  }
}

/** Only successful eyeball reads count; a worker's fetch to the zone is logged again as a subrequest. */
function isBillableRead(row: Record<string, unknown>, bytes: number) {
  const status = Number(row.EdgeResponseStatus)
  return (status === 200 || status === 206) && bytes > 0 && row.WorkerSubrequest !== true && !isExcludedHost(stringField(row, 'ClientRequestHost'))
}

/**
 * One Logpush http_requests line (NDJSON) -> billed download, or null. The
 * job already filters paths and statuses; the checks are repeated so a job
 * with a wider filter cannot bill other traffic.
 */
/** EdgeStartTimestamp (timestamp_format unixnano) -> unix ms, or null. */
export function edgeStartMs(value: unknown) {
  const ns = typeof value === 'string' && /^\d+$/.test(value) ? Number(BigInt(value) / 1_000_000n) : Number(value) / 1e6
  return Number.isFinite(ns) && ns > 0 ? Math.floor(ns) : null
}

/**
 * Bucket width of the event time. One minute keeps an update's many file
 * reads in one point per device, while a billing cycle that starts at any
 * second (Stripe anchors keep their time) misplaces at most that minute of
 * one device's reads; an hour could misplace 59 minutes.
 */
const EVENT_BUCKET_SECONDS = 60

/** Unix seconds of the start of the UTC minute of `eventMs`. */
export function eventMinuteSeconds(eventMs: number) {
  return Math.floor(eventMs / 1000 / EVENT_BUCKET_SECONDS) * EVENT_BUCKET_SECONDS
}

export function parseFilesBandwidthLine(line: string, stats?: FilesBandwidthReadStats, options: FilesBandwidthParseOptions = { cutoverMs: null }): FilesBandwidthLine | null {
  if (!line.trim())
    return null
  if (stats)
    stats.lines++
  const row = parseLogRow(line)
  if (!row)
    return countOutcome(stats, 'invalid')
  const path = stringField(row, 'ClientRequestPath')
  const uri = stringField(row, 'ClientRequestURI')
  const rayId = stringField(row, 'RayID')
  const bytes = Number(row.EdgeResponseBodyBytes)
  const eventMs = edgeStartMs(row.EdgeStartTimestamp)
  if (!path || !uri || !rayId || !Number.isFinite(bytes) || eventMs === null)
    return countOutcome(stats, 'invalid')
  const fileId = readPathFileId(path)
  if (!fileId || !isBillableRead(row, bytes))
    return countOutcome(stats, 'ignored')
  // The read route also serves base64 TUS upload IDs; decode them like the files worker does.
  const decodedFileId = decodeFileId(fileId)
  const scope = parseAppScopedAttachmentPath(decodeTusUploadStorageKey(decodedFileId) ?? decodedFileId)
  if (scope?.kind !== 'scoped' || scope.app_id.length > MAX_ID_LENGTH || !isIndexableAppId(scope.app_id))
    return countOutcome(stats, 'ignored')
  const deviceId = deviceIdOfRequestUri(uri)
  if (!deviceId)
    return countOutcome(stats, 'noDevice')
  // Each download is counted by one writer only: before the cutover, the files worker handler.
  if (!replayCountsFileBandwidth(options.cutoverMs, eventMs, options.untilMs ?? null))
    return countOutcome(stats, 'beforeCutover')
  const requestKey = logRowRequestKey(rayId, edgeStartToken(line, row.EdgeStartTimestamp), stringField(row, 'ClientRequestHost'), path)
  return { appId: scope.app_id, deviceId, bytes: Math.floor(bytes), rayId, requestKey, eventMs }
}

export async function* readLogpushLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const { stream: raw, gzip } = await reopenLogpushByteStream(stream)
  const bytes = gzip ? raw.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>) : raw
  const text = bytes.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>)
  let buffered = ''
  for await (const part of text as unknown as AsyncIterable<string>) {
    buffered += part
    let newline = buffered.indexOf('\n')
    while (newline !== -1) {
      yield buffered.slice(0, newline)
      buffered = buffered.slice(newline + 1)
      newline = buffered.indexOf('\n')
    }
  }
  if (buffered)
    yield buffered
}

/** [app_id, device_id, bytes, UTC minute of the requests in unix seconds]: one Analytics Engine data point. */
export type FilesBandwidthEntry = [string, string, number, number]

export interface FilesBandwidthAggregate {
  entry: FilesBandwidthEntry
  /** Request keys summed in the entry: the chunk claim is made of them. */
  requestKeys: string[]
}

function compareAggregates(a: FilesBandwidthAggregate, b: FilesBandwidthAggregate) {
  const [appA, deviceA, , hourA] = a.entry
  const [appB, deviceB, , hourB] = b.entry
  if (appA !== appB)
    return appA < appB ? -1 : 1
  if (deviceA !== deviceB)
    return deviceA < deviceB ? -1 : 1
  return hourA - hourB
}

/** Sums bytes per (app_id, device_id, UTC minute), dropping repeated requests (requestKey). Sorted, so a file always yields the same chunks. */
export async function aggregateFilesBandwidth(lines: Iterable<string> | AsyncIterable<string>, stats: FilesBandwidthReadStats = emptyFilesBandwidthReadStats(), options: FilesBandwidthParseOptions = { cutoverMs: null }) {
  const totals = new Map<string, FilesBandwidthAggregate>()
  const seen = new Set<string>()
  for await (const line of lines) {
    const read = parseFilesBandwidthLine(line, stats, options)
    if (!read)
      continue
    if (seen.has(read.requestKey)) {
      stats.duplicates++
      continue
    }
    seen.add(read.requestKey)
    stats.counted++
    stats.bytes += read.bytes
    const hour = eventMinuteSeconds(read.eventMs)
    const key = `${read.appId}\n${read.deviceId}\n${hour}`
    const aggregate = totals.get(key)
    if (aggregate) {
      aggregate.entry[2] += read.bytes
      aggregate.requestKeys.push(read.requestKey)
    }
    else {
      totals.set(key, { entry: [read.appId, read.deviceId, read.bytes, hour], requestKeys: [read.requestKey] })
    }
  }
  return [...totals.values()].sort(compareAggregates)
}

const utf8 = new TextEncoder()

/** Groups sums into replay messages under the Analytics Engine and queue message limits. */
export function chunkFilesBandwidth(aggregates: FilesBandwidthAggregate[]) {
  const chunks: FilesBandwidthAggregate[][] = []
  let current: FilesBandwidthAggregate[] = []
  let bytes = 0
  for (const aggregate of aggregates) {
    const size = utf8.encode(JSON.stringify(aggregate.entry)).byteLength + 1
    if (current.length > 0 && (current.length >= MAX_ENTRIES_PER_CHUNK || bytes + size > MAX_BYTES_PER_CHUNK)) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    current.push(aggregate)
    bytes += size
  }
  if (current.length > 0)
    chunks.push(current)
  return chunks
}

/**
 * SHA-256 of the request keys a chunk sums. The same requests always give the same
 * claim: a repeated message, and a Logpush file pushed twice (Logpush is at
 * least once, and a second push has a new object key), write nothing again.
 */
function compareAscii(a: string, b: string) {
  if (a === b)
    return 0
  return a < b ? -1 : 1
}

export async function filesBandwidthChunkClaim(chunk: FilesBandwidthAggregate[]) {
  const keys = chunk.flatMap(aggregate => aggregate.requestKeys).sort(compareAscii).join('\n')
  const digest = await crypto.subtle.digest('SHA-256', utf8.encode(keys))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export interface FilesBandwidthChunkMessage {
  filesBandwidth: {
    /** Logpush object key (for logs). */
    file: string
    /** Index of the chunk in the file (for logs). */
    chunk: number
    /** filesBandwidthChunkClaim: the idempotency key. */
    claim: string
    entries: FilesBandwidthEntry[]
  }
}

export function isFilesBandwidthChunkMessage(body: unknown): body is FilesBandwidthChunkMessage {
  const chunk = body && typeof body === 'object' ? (body as FilesBandwidthChunkMessage).filesBandwidth : null
  return Boolean(chunk && typeof chunk.file === 'string' && /^[0-9a-f]{64}$/.test(String(chunk.claim)) && Array.isArray(chunk.entries))
}

/** Chunk messages of one Logpush file's lines. */
export async function buildFilesBandwidthMessages(file: string, lines: Iterable<string> | AsyncIterable<string>, stats: FilesBandwidthReadStats = emptyFilesBandwidthReadStats(), options: FilesBandwidthParseOptions = { cutoverMs: null }) {
  const chunks = chunkFilesBandwidth(await aggregateFilesBandwidth(lines, stats, options))
  return Promise.all(chunks.map(async (chunk, index): Promise<FilesBandwidthChunkMessage> => ({
    filesBandwidth: { file, chunk: index, claim: await filesBandwidthChunkClaim(chunk), entries: chunk.map(aggregate => aggregate.entry) },
  })))
}

/** Rest of a Logpush file whose sendBatch failed part way: resume from `fromGroup`. */
export interface FilesBandwidthFileResumeMessage {
  filesBandwidthFile: string
  fromGroup: number
  /** Failed resumes so far; missing on the first one. */
  attempt?: number
}

export function isFilesBandwidthFileResumeMessage(body: unknown): body is FilesBandwidthFileResumeMessage {
  return Boolean(body && typeof body === 'object'
    && typeof (body as FilesBandwidthFileResumeMessage).filesBandwidthFile === 'string'
    && Number.isInteger((body as FilesBandwidthFileResumeMessage).fromGroup))
}

/** Splits chunk messages into sendBatch calls (100 messages, 256 KB). */
export function groupFilesBandwidthMessages(messages: FilesBandwidthChunkMessage[]) {
  const groups: FilesBandwidthChunkMessage[][] = []
  let current: FilesBandwidthChunkMessage[] = []
  let bytes = 0
  for (const message of messages) {
    const size = utf8.encode(JSON.stringify(message)).byteLength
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

export interface FilesBandwidthEnv {
  FILES_BANDWIDTH_LOGS?: R2Bucket
  FILES_BANDWIDTH_REPLAY?: Queue
  BANDWIDTH_USAGE?: AnalyticsEngineDataset
  /** Shared cutover instant (filesBandwidthCutover.ts); unset: the replay counts nothing. */
  FILES_BANDWIDTH_LOGPUSH_FROM?: string
  /** Rollback instant (filesBandwidthCutover.ts): newer lines are left to the handler. */
  FILES_BANDWIDTH_LOGPUSH_UNTIL?: string
}

/** False for the objects this pipeline writes itself (claims, progress). */
export function isFilesBandwidthLogKey(key: string) {
  return !key.startsWith(FILES_BANDWIDTH_PROGRESS_PREFIX) && !key.startsWith(FILES_BANDWIDTH_DONE_PREFIX)
    && !key.startsWith(FILES_BANDWIDTH_DEAD_PREFIX)
}

/** Ends in .json: the bucket notification only fires for Logpush's .log.gz files. */
function progressKey(logKey: string) {
  return `${FILES_BANDWIDTH_PROGRESS_PREFIX}${logKey}.json`
}

async function readProgress(bucket: R2Bucket, logKey: string) {
  const object = await bucket.get(progressKey(logKey))
  if (!object)
    return 0
  try {
    const parsed = JSON.parse(await object.text()) as { groupsSent?: number }
    return typeof parsed.groupsSent === 'number' && parsed.groupsSent > 0 ? parsed.groupsSent : 0
  }
  catch {
    return 0
  }
}

async function moveFilesBandwidthLogToDeadLetter(bucket: R2Bucket, key: string) {
  const deadKey = `${FILES_BANDWIDTH_DEAD_PREFIX}${key}`
  if (!await bucket.head(deadKey)) {
    const object = await bucket.get(key)
    if (object) {
      const body = await object.arrayBuffer()
      await bucket.put(deadKey, body, { httpMetadata: object.httpMetadata, customMetadata: object.customMetadata })
    }
  }
  await bucket.delete(key).catch(() => undefined)
  await bucket.delete(progressKey(key)).catch(() => undefined)
}

async function buildFilesBandwidthMessagesFromObject(bucket: R2Bucket, key: string, stats: FilesBandwidthReadStats, options: FilesBandwidthParseOptions) {
  const object = await bucket.get(key)
  if (!object)
    return { messages: null as FilesBandwidthChunkMessage[] | null, missing: true as const, poison: false as const }
  try {
    const messages = await buildFilesBandwidthMessages(key, readLogpushLines(object.body as unknown as ReadableStream<Uint8Array>), stats, options)
    return { messages, missing: false as const, poison: false as const }
  }
  catch (error) {
    if (!isLogpushDecodePoisonError(error))
      throw error
    const reason = error instanceof Error ? error.message : String(error)
    cloudlog({ message: 'files bandwidth logpush poison', key, error: reason })
    await moveFilesBandwidthLogToDeadLetter(bucket, key)
    return { messages: null, missing: false as const, poison: true as const, error: reason }
  }
}

/**
 * Logpush file -> chunk messages. The file is deleted once every chunk is
 * queued, so a repeated R2 notification then finds nothing.
 */
export async function enqueueFilesBandwidthFile(env: FilesBandwidthEnv, key: string, fromGroup = 0, attempt = 0) {
  const bucket = env.FILES_BANDWIDTH_LOGS
  const queue = env.FILES_BANDWIDTH_REPLAY
  if (!bucket || !queue)
    throw new Error('Files bandwidth bindings are missing')
  if (!isFilesBandwidthLogKey(key))
    return { skipped: true }
  const cutoverMs = parseFilesBandwidthCutover(env.FILES_BANDWIDTH_LOGPUSH_FROM)
  // No cutover: the files worker handler counts every download. The file is
  // left to the bucket lifecycle, so the logs show it was never replayed.
  if (cutoverMs === null)
    return { disabled: true }
  const stats = emptyFilesBandwidthReadStats()
  const untilMs = parseFilesBandwidthCutover(env.FILES_BANDWIDTH_LOGPUSH_UNTIL)
  const built = await buildFilesBandwidthMessagesFromObject(bucket, key, stats, { cutoverMs, untilMs })
  if (built.missing)
    return { missing: true }
  if (built.poison)
    return { poison: true, error: built.error, ...stats, chunks: 0 }
  const messages = built.messages!
  const groups = groupFilesBandwidthMessages(messages)
  const startGroup = Math.max(fromGroup, await readProgress(bucket, key))
  for (let index = startGroup; index < groups.length; index++) {
    try {
      await queue.sendBatch(groups[index]!.map(body => ({ body })))
      await bucket.put(progressKey(key), JSON.stringify({ groupsSent: index + 1 }))
    }
    catch (error) {
      // Bounded: past the budget, throw so the queue's own max_retries and DLQ take over.
      if (attempt + 1 >= MAX_RESUME_ATTEMPTS)
        throw error
      const resume: FilesBandwidthFileResumeMessage = { filesBandwidthFile: key, fromGroup: index, attempt: attempt + 1 }
      await queue.send(resume, { delaySeconds: RESUME_DELAY_SECONDS })
      return { ...stats, chunks: messages.length, resumeFromGroup: index, error: String(error) }
    }
  }
  await bucket.delete(progressKey(key)).catch(() => undefined)
  await bucket.delete(key).catch(() => undefined)
  return { ...stats, chunks: messages.length }
}

const CREATE_ONLY = { onlyIf: new Headers({ 'if-none-match': '*' }) }

/** The queue delivery attempt that tries to claim a chunk. */
export interface FilesBandwidthDelivery { id: string, attempt: number }

/** Unique to one delivery attempt, so a re-read can tell our claim from any other. */
function claimToken(delivery: FilesBandwidthDelivery) {
  return `${delivery.id || 'local'}|${delivery.attempt}|${crypto.randomUUID()}`
}

/**
 * 'owned': this attempt created the claim and writes the points. 'duplicate':
 * the claim exists, whoever made it (another message, or an earlier attempt
 * of this one that may already have written): never write. Throws when the
 * outcome is unknown; the retry then finds the claim, if the put committed,
 * and writes nothing (at most once).
 */
async function claimChunk(bucket: R2Bucket, claim: string, delivery: FilesBandwidthDelivery): Promise<'owned' | 'duplicate'> {
  if (await bucket.head(claim))
    return 'duplicate'
  const token = claimToken(delivery)
  try {
    return await bucket.put(claim, token, CREATE_ONLY as Parameters<R2Bucket['put']>[2]) ? 'owned' : 'duplicate'
  }
  catch (error) {
    // A conditional put can commit after its response is lost: only our own token proves ownership.
    const stored = await bucket.get(claim).catch(() => null)
    if (!stored)
      throw error
    return await stored.text() === token ? 'owned' : 'duplicate'
  }
}

/**
 * Writes one chunk at most once: the claim comes first and is never undone,
 * so a repeated message writes nothing. Entries are validated before it, and
 * nothing that can fail runs between owning the claim and the in-memory data
 * point writes.
 */
export async function replayFilesBandwidthChunk(env: FilesBandwidthEnv, message: FilesBandwidthChunkMessage, delivery: FilesBandwidthDelivery = { id: '', attempt: 1 }) {
  const bucket = env.FILES_BANDWIDTH_LOGS
  const dataset = env.BANDWIDTH_USAGE
  if (!bucket || !dataset)
    throw new Error('Files bandwidth bindings are missing')
  // Validate before the claim, so nothing that can be rejected runs after it.
  const entries = message.filesBandwidth.entries.slice(0, MAX_ENTRIES_PER_CHUNK)
  const validEntries = entries.filter((entry): entry is FilesBandwidthEntry => {
    const [appId, deviceId, bytes, hour] = entry
    return typeof appId === 'string' && isIndexableAppId(appId) && typeof deviceId === 'string'
      && typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
      && typeof hour === 'number' && Number.isInteger(hour) && hour > 0
  })
  const claim = `${FILES_BANDWIDTH_DONE_PREFIX}${message.filesBandwidth.claim}`
  if (await claimChunk(bucket, claim, delivery) === 'duplicate')
    return { written: 0, duplicate: true }
  let written = 0
  let rejected = 0
  // Entries that will never be written (invalid or rejected): logged by the caller to reconcile.
  const lostEntries: unknown[] = entries.filter(entry => !validEntries.includes(entry as FilesBandwidthEntry))
  for (const entry of validEntries) {
    const [appId, deviceId, bytes, hour] = entry
    // One bad point must not discard the rest of an already claimed chunk.
    try {
      // double2: event time, so readers bill the day of the download, not of the replay.
      dataset.writeDataPoint({ blobs: [deviceId, 'logpush'], doubles: [bytes, hour], indexes: [appId] })
      written++
    }
    catch {
      rejected++
      lostEntries.push(entry)
    }
  }
  return { written, rejected, invalid: entries.length - validEntries.length, lostEntries, duplicate: false }
}

export function isFilesBandwidthQueue(queue: string) {
  return queue === FILES_BANDWIDTH_FILES_QUEUE || queue === FILES_BANDWIDTH_REPLAY_QUEUE
}

/** One message of either queue. Throws only when the message must be retried. */
export async function handleFilesBandwidthMessage(env: FilesBandwidthEnv, requestId: string, body: unknown, attempt = 1) {
  if (isFilesBandwidthChunkMessage(body)) {
    const result = await replayFilesBandwidthChunk(env, body, { id: requestId, attempt })
    if (result.duplicate)
      cloudlog({ requestId, message: 'files bandwidth chunk already written', file: body.filesBandwidth.file, chunk: body.filesBandwidth.chunk })
    // The claim is taken, so a retry could not recover these points (at most
    // once): log them, with what identifies the chunk and its bytes, before the
    // ack so an operator can reconcile from the Logpush file. A log rather than a
    // metric: it only happens on malformed entries or an Analytics Engine
    // rejection, and the entries are needed to reconcile, not a counter.
    else if ((result.rejected ?? 0) > 0 || (result.invalid ?? 0) > 0)
      cloudlogErr({ requestId, message: 'files bandwidth points not written', file: body.filesBandwidth.file, chunk: body.filesBandwidth.chunk, claim: body.filesBandwidth.claim, written: result.written, rejected: result.rejected, invalid: result.invalid, entries: result.lostEntries })
    return
  }
  if (isFilesBandwidthFileResumeMessage(body)) {
    const result = await enqueueFilesBandwidthFile(env, body.filesBandwidthFile, body.fromGroup, Number.isInteger(body.attempt) ? body.attempt! : 0)
    cloudlog({ requestId, message: 'files bandwidth file resumed', key: body.filesBandwidthFile, fromGroup: body.fromGroup, ...result })
    return
  }
  const key = getR2NotificationObjectKey(body)
  if (key) {
    const result = await enqueueFilesBandwidthFile(env, key)
    const message = 'skipped' in result && result.skipped
      ? 'files bandwidth ignored internal object'
      : 'poison' in result && result.poison
        ? 'files bandwidth poison file dropped'
        : 'missing' in result && result.missing
          ? 'files bandwidth file already replayed or expired'
          : 'files bandwidth file queued'
    cloudlog({ requestId, message, key, ...result })
  }
}

export async function handleFilesBandwidthBatch(batch: MessageBatch<unknown>, env: FilesBandwidthEnv) {
  // Sequential on purpose: each chunk message writes up to 200 Analytics Engine
  // points and one invocation allows 250, so messages must not run in parallel.
  for (const message of batch.messages) {
    try {
      await handleFilesBandwidthMessage(env, message.id, message.body, message.attempts) // NOSONAR: sequential by design, see above
      message.ack()
    }
    catch (error) {
      cloudlog({ requestId: message.id, message: 'files bandwidth queue error', queue: batch.queue, error })
      message.retry()
    }
  }
}
