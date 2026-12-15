import type { PluginStateAppDoc, PluginStatePointer } from './pluginStateFormat.ts'
import { isPluginStateGeneration, pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from './pluginStateFormat.ts'
import { PREWARM_MAX_APPS } from './pluginStatePrewarmLimits.ts'
import { parsePluginStateApp, parsePluginStateManifestStorage, parsePluginStatePointer, parsePluginStateVersion } from './pluginStateValidation.ts'
import { isValidAppIdFormat } from './utils.ts'

/** Bundles warmed per app beside its app document (channel and rollout bundles). */
export const PREWARM_MAX_BUNDLES = 8
/** At most 1 app document + up to PREWARM_MAX_BUNDLES version & manifest docs. */
export const MAX_PUSH_PREWARM_ENTRIES_PER_APP = 1 + PREWARM_MAX_BUNDLES * 2
/** Maximum gzipped request size accepted/sent for push prewarm payloads (4 MiB). */
export const MAX_PUSH_PREWARM_COMPRESSED_BYTES = 4 * 1024 * 1024
/** Maximum uncompressed JSON size accepted/sent for push prewarm payloads (12 MiB). */
export const MAX_PUSH_PREWARM_BYTES = 12 * 1024 * 1024

export type PushedPluginStateKind = 'app' | 'version' | 'manifest'

export interface PushedPluginStateEntry {
  kind: PushedPluginStateKind
  params: Record<string, string>
  logicalKey: string
  pointer: PluginStatePointer | null
  revision: string | null
  value: unknown
}

export interface PushedPluginStateApp {
  app_id: string
  revision: string | null
  entries: PushedPluginStateEntry[]
}

export class PayloadTooLargeError extends Error {
  constructor(message = 'Prewarm payload exceeds size limit') {
    super(message)
    this.name = 'PayloadTooLargeError'
  }
}

export class UnsupportedEncodingError extends Error {
  constructor(message = 'Unsupported Content-Encoding') {
    super(message)
    this.name = 'UnsupportedEncodingError'
  }
}

const utf8Decoder = new TextDecoder()

/** Bundle id/name pairs served by the app's channels (current and rollout bundles). */
export function prewarmBundles(doc: PluginStateAppDoc): { id: number, name: string }[] {
  const bundles = new Map<number, string>()
  for (const row of doc.channels ?? []) {
    for (const version of [row.version, row.rolloutVersion]) {
      const id = Number(version?.id)
      if (Number.isSafeInteger(id) && id > 0 && typeof version.name === 'string' && version.name !== 'builtin' && !bundles.has(id))
        bundles.set(id, version.name)
    }
  }
  return [...bundles].slice(0, PREWARM_MAX_BUNDLES).map(([id, name]) => ({ id, name }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readStreamBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value || value.byteLength === 0)
        continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new PayloadTooLargeError(`Prewarm payload exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  if (chunks.length === 1)
    return chunks[0]
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function transformBytesBounded(
  input: Uint8Array,
  transform: TransformStream<Uint8Array, Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const writer = transform.writable.getWriter()
  let aborted = false
  let writeError: unknown = null
  // Start writing concurrently with reading so large payloads never deadlock on transform backpressure.
  const writing = writer.write(input)
    .then(() => writer.close())
    .catch((error: unknown) => {
      if (!aborted)
        writeError = error
    })
  try {
    const out = await readStreamBounded(transform.readable, maxBytes)
    await writing
    if (writeError)
      throw writeError
    return out
  }
  catch (error) {
    aborted = true
    void writer.abort(error).catch(() => undefined)
    await writing
    throw error
  }
}

export function gzipBytesBounded(bytes: Uint8Array, maxCompressedBytes = MAX_PUSH_PREWARM_COMPRESSED_BYTES): Promise<Uint8Array> {
  const compressor = new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>
  return transformBytesBounded(bytes, compressor, maxCompressedBytes)
}

export function gunzipBytesBounded(compressed: Uint8Array, maxUncompressedBytes = MAX_PUSH_PREWARM_BYTES): Promise<Uint8Array> {
  const decompressor = new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>
  return transformBytesBounded(compressed, decompressor, maxUncompressedBytes)
}

export async function readPrewarmRequestBody(
  request: Request,
  limits?: { maxCompressedBytes?: number, maxUncompressedBytes?: number },
): Promise<unknown> {
  const maxCompressedBytes = limits?.maxCompressedBytes ?? MAX_PUSH_PREWARM_COMPRESSED_BYTES
  const maxUncompressedBytes = limits?.maxUncompressedBytes ?? MAX_PUSH_PREWARM_BYTES
  const rawEncoding = request.headers.get('content-encoding')?.trim().toLowerCase() ?? ''
  if (rawEncoding !== '' && rawEncoding !== 'identity' && rawEncoding !== 'gzip')
    throw new UnsupportedEncodingError(`Unsupported Content-Encoding: ${rawEncoding}`)

  const isGzip = rawEncoding === 'gzip'
  const wireLimit = isGzip ? maxCompressedBytes : maxUncompressedBytes
  const contentLengthHeader = request.headers.get('content-length')?.trim()
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const contentLength = Number(contentLengthHeader)
    if (Number.isFinite(contentLength) && contentLength > wireLimit)
      throw new PayloadTooLargeError(`Prewarm payload exceeds ${wireLimit} bytes`)
  }

  if (!request.body)
    return null

  const wireBytes = await readStreamBounded(request.body as unknown as ReadableStream<Uint8Array>, wireLimit)
  const jsonBytes = isGzip ? await gunzipBytesBounded(wireBytes, maxUncompressedBytes) : wireBytes
  return JSON.parse(utf8Decoder.decode(jsonBytes)) as unknown
}

export const PUSH_PREWARM_MAX_VERSION_NAME_LENGTH = 256

export function isUriEncodable(value: string): boolean {
  try {
    encodeURIComponent(value)
    return true
  }
  catch (error) {
    if (error instanceof URIError)
      return false
    throw error
  }
}

async function parsePushedEntry(
  entry: unknown,
  appId: string,
): Promise<PushedPluginStateEntry | null> {
  if (!isRecord(entry))
    return null
  const kind = entry.kind
  if (kind !== 'app' && kind !== 'version' && kind !== 'manifest')
    return null
  const logicalKey = entry.logicalKey
  if (typeof logicalKey !== 'string' || logicalKey.length === 0 || logicalKey.length > 512)
    return null
  if (!isRecord(entry.params))
    return null

  const paramKeys = Object.keys(entry.params)
  let params: Record<string, string>
  if (kind === 'app') {
    if (paramKeys.length !== 1 || paramKeys[0] !== 'app_id' || entry.params.app_id !== appId)
      return null
    if (logicalKey !== await pluginStateAppKey(appId))
      return null
    params = { app_id: appId }
  }
  else if (kind === 'version') {
    if (paramKeys.length !== 2 || !Object.hasOwn(entry.params, 'app_id') || !Object.hasOwn(entry.params, 'name'))
      return null
    const name = entry.params.name
    if (entry.params.app_id !== appId || typeof name !== 'string' || name.length === 0 || name.length > PUSH_PREWARM_MAX_VERSION_NAME_LENGTH)
      return null
    if (!isUriEncodable(name))
      return null
    const expectedVersionKey = await pluginStateVersionKey(appId, name)
    if (logicalKey !== expectedVersionKey)
      return null
    params = { app_id: appId, name }
  }
  else {
    if (paramKeys.length !== 2 || !Object.hasOwn(entry.params, 'app_id') || !Object.hasOwn(entry.params, 'version_id'))
      return null
    const versionId = entry.params.version_id
    if (entry.params.app_id !== appId || typeof versionId !== 'string' || !/^[1-9]\d{0,18}$/.test(versionId))
      return null
    if (logicalKey !== pluginStateManifestKey(versionId))
      return null
    params = { app_id: appId, version_id: versionId }
  }

  const revision = entry.revision
  let pointer: PluginStatePointer | null = null
  let value: unknown = null

  if (entry.pointer === null) {
    if (revision !== null || entry.value !== null)
      return null
  }
  else {
    try {
      pointer = parsePluginStatePointer(entry.pointer)
    }
    catch {
      return null
    }
    if (revision !== pointer.generation)
      return null
    if (pointer.kvKey === null) {
      if (entry.value !== null)
        return null
    }
    else {
      if (pointer.kvKey !== await pluginStateImmutableKey(logicalKey, pointer.generation))
        return null
      if (entry.value === null)
        return null
      try {
        if (kind === 'app') {
          const parsedApp = parsePluginStateApp(entry.value)
          if (parsedApp.app_id !== appId)
            return null
          value = parsedApp
        }
        else if (kind === 'version') {
          value = parsePluginStateVersion(entry.value)
        }
        else {
          const parsedManifest = parsePluginStateManifestStorage(entry.value)
          if (parsedManifest.app_id !== appId || String(parsedManifest.version_id) !== params.version_id)
            return null
          value = parsedManifest
        }
      }
      catch {
        return null
      }
    }
  }

  return {
    kind,
    params,
    logicalKey,
    pointer,
    revision,
    value,
  }
}

export async function parsePushedPluginStatePayload(raw: unknown): Promise<PushedPluginStateApp[] | null> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PREWARM_MAX_APPS)
    return null

  const seenApps = new Set<string>()
  const apps: PushedPluginStateApp[] = []

  for (const item of raw) {
    if (!isRecord(item))
      return null
    const appId = item.app_id
    if (typeof appId !== 'string' || !isValidAppIdFormat(appId) || seenApps.has(appId))
      return null
    seenApps.add(appId)

    const revision = item.revision
    if (revision !== null && !isPluginStateGeneration(revision))
      return null

    if (!Array.isArray(item.entries) || item.entries.length === 0 || item.entries.length > MAX_PUSH_PREWARM_ENTRIES_PER_APP)
      return null

    const seenEntryKeys = new Set<string>()
    const entries: PushedPluginStateEntry[] = []
    let hasAppEntry = false
    let appEntryRevision: string | null = null
    let versionCount = 0
    let manifestCount = 0

    for (const rawEntry of item.entries) {
      const entry = await parsePushedEntry(rawEntry, appId)
      if (!entry)
        return null
      const entryKey = `${entry.kind}\0${entry.logicalKey}`
      if (seenEntryKeys.has(entryKey))
        return null
      seenEntryKeys.add(entryKey)

      if (entry.kind === 'app') {
        if (hasAppEntry)
          return null
        hasAppEntry = true
        appEntryRevision = entry.revision
      }
      else if (entry.kind === 'version') {
        if (++versionCount > PREWARM_MAX_BUNDLES)
          return null
      }
      else {
        if (++manifestCount > PREWARM_MAX_BUNDLES)
          return null
      }
      entries.push(entry)
    }

    if (hasAppEntry && revision !== appEntryRevision)
      return null

    apps.push({ app_id: appId, revision, entries })
  }

  return apps
}
