import type { Context } from 'hono'
import type { PluginStateSession } from './pluginState.ts'
import type { PluginStateManifestDoc } from './pluginStateFormat.ts'
import { CacheHelper } from './cache.ts'
import { simpleError } from './hono.ts'
import { closeClient, getPgClient } from './pg.ts'
import { abandonPluginStateRequest, isPluginStateMiss, PluginStateMiss, shouldUsePluginState, startPluginStateRequest } from './pluginState.ts'
import { evalManifestSizeLookup, evalManifestVersionSizes } from './pluginStateEval.ts'
import { MAX_PLUGIN_STATE_DOCUMENTS } from './pluginStateReadBudget.ts'
import { markPluginStateServed } from './pluginStateSwitch.ts'
import { pluginStateAppCacheTag } from './updatesCacheTag.ts'
import { backgroundTask } from './utils.ts'
import { versionManifestSizeRowsSql } from './version_manifest_sql.ts'

// Manifest rows are inserted once per version (manifest_persist) and never
// rewritten; only untrusted file_size values get backfilled later by
// on_manifest_create. A version's hash -> size map is therefore stable once
// every size is known, so complete DB maps keep their original untagged cache.
// KV maps are isolated so a canary never populates or evicts the DB cohort.
const MANIFEST_SIZES_CACHE_PATH = '/.manifest-sizes-v1'
const MANIFEST_SIZES_KV_CACHE_PATH = '/.plugin-state-manifest-sizes-v1'
const MANIFEST_SIZES_CACHE_TTL_SECONDS = 86400
const MANIFEST_SIZES_KV_CACHE_TTL_SECONDS = 30
// A cache miss reads the whole version (one index-only scan, bounded by bundle
// file count) so the map serves every later subset request. Plugin requests are
// scoped to the one bundle being downloaded; requests spanning several versions
// keep the hash-scoped lookup without caching.
const MANIFEST_SIZES_MAX_CACHED_VERSIONS = 1
// Request bounds for this unauthenticated endpoint. Every distinct version id
// reads that bundle's whole manifest, and the file list goes into one jsonb
// parameter, so neither may grow with the request. A device asks for the files
// of the one bundle it downloads, and uploads cap a bundle manifest at
// MAX_MANIFEST_ENTRIES files (utils/manifest_limits.ts): the same limit here.
// The plugin runtime does not import utils/, so the value is repeated and a
// unit test keeps the two equal.
// The version cap stays above the KV document budget so such requests keep
// their batched replica fallback.
export const MAX_MANIFEST_SIZE_FILES = 10_000
export const MAX_MANIFEST_SIZE_VERSIONS = 32

interface ManifestSizeRow {
  file_hash: string
  // pg returns bigint columns as strings at runtime.
  version_id: number | string | null
  file_size: number | string | null
}

export interface ManifestSizeRequestFile {
  file_name?: string | null
  file_hash?: string | null
  download_url?: string | null
}

export interface NormalizedManifestSizeFile {
  file_name: string | null
  file_hash: string
  download_url: string | null
  version_id: number | null
}

export interface ManifestSizeResultFile {
  file_name: string | null
  file_hash: string
  download_url: string | null
  size?: number
  error?: string
}

export interface ManifestDownloadSizeResult {
  totalSize: number
  knownFiles: number
  unknownFiles: number
  files: ManifestSizeResultFile[]
}

function versionIdFromDownloadUrlSlow(downloadUrl: string): number | null {
  try {
    const parsed = new URL(downloadUrl)
    return parseManifestSizeVersionId(parsed.searchParams.get('key')) ?? null
  }
  catch {
    return null
  }
}

function findValidatedOriginPrefixEnd(url: string, schemeEnd: number, queryIdx: number): number {
  let hostEnd = queryIdx
  let portStart = -1
  let portEnd = queryIdx
  let prevDash = false
  let hasDoubleDash = false
  let hasAlphaEnd = false
  let prefixEnd = queryIdx

  for (let i = schemeEnd; i < queryIdx; i++) {
    const code = url.charCodeAt(i)
    if (code === 47 /* / */) {
      if (portStart === -1)
        hostEnd = i
      else
        portEnd = i
      prefixEnd = i + 1
      break
    }
    if (portStart !== -1) {
      if (code < 48 || code > 57)
        return -1
      continue
    }
    if (code === 58 /* : */) {
      hostEnd = i
      portStart = i + 1
      continue
    }
    const isAlpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    const isDigit = code >= 48 && code <= 57
    if (!isAlpha && !isDigit && code !== 45 /* - */ && code !== 46 /* . */)
      return -1
    if (code === 45 /* - */) {
      if (prevDash)
        hasDoubleDash = true
      prevDash = true
    }
    else {
      prevDash = false
    }
    hasAlphaEnd = isAlpha
  }

  if (hostEnd <= schemeEnd)
    return -1

  if (portStart !== -1) {
    const portLen = portEnd - portStart
    if (portLen === 0 || portLen > 5)
      return -1
    let port = 0
    for (let i = portStart; i < portEnd; i++)
      port = port * 10 + (url.charCodeAt(i) - 48)
    if (port > 65535)
      return -1
  }

  if (!hasAlphaEnd) {
    if (hostEnd - schemeEnd !== 9 || !url.startsWith('127.0.0.1', schemeEnd))
      return -1
  }
  else if (hasDoubleDash) {
    return -1
  }

  return prefixEnd
}

function extractVersionIdFromValidatedUrl(downloadUrl: string, queryIdx: number, hashIdx: number): number | null {
  const queryEnd = hashIdx === -1 ? downloadUrl.length : hashIdx

  // Fast path: `?key=<digits>` as the first query parameter (true for all Capgo download URLs).
  if (
    queryIdx + 5 < queryEnd
    && downloadUrl.charCodeAt(queryIdx + 1) === 107 /* k */
    && downloadUrl.charCodeAt(queryIdx + 2) === 101 /* e */
    && downloadUrl.charCodeAt(queryIdx + 3) === 121 /* y */
    && downloadUrl.charCodeAt(queryIdx + 4) === 61 /* = */
  ) {
    let value = 0
    let i = queryIdx + 5
    let clean = true
    for (; i < queryEnd; i++) {
      const code = downloadUrl.charCodeAt(i)
      if (code === 38 /* & */)
        break
      if (code < 48 || code > 57) {
        clean = false
        break
      }
      value = value * 10 + (code - 48)
      if (value > Number.MAX_SAFE_INTEGER)
        return null
    }
    if (clean && i > queryIdx + 5)
      return value > 0 ? value : null
  }

  let pos = queryIdx + 1
  while (pos < queryEnd) {
    const ampIdx = downloadUrl.indexOf('&', pos)
    const segEnd = ampIdx === -1 || ampIdx > queryEnd ? queryEnd : ampIdx
    for (let i = pos; i < segEnd; i++) {
      const code = downloadUrl.charCodeAt(i)
      if (code === 37 /* % */ || code === 43 /* + */ || code < 32)
        return versionIdFromDownloadUrlSlow(downloadUrl)
    }

    const segLen = segEnd - pos
    if (
      segLen >= 3
      && downloadUrl.charCodeAt(pos) === 107 /* k */
      && downloadUrl.charCodeAt(pos + 1) === 101 /* e */
      && downloadUrl.charCodeAt(pos + 2) === 121 /* y */
    ) {
      if (segLen === 3)
        return null
      if (downloadUrl.charCodeAt(pos + 3) === 61 /* = */) {
        let start = pos + 4
        let end = segEnd
        while (start < end && downloadUrl.charCodeAt(start) === 32)
          start++
        while (end > start && downloadUrl.charCodeAt(end - 1) === 32)
          end--
        if (start >= end)
          return null
        let value = 0
        for (let i = start; i < end; i++) {
          const code = downloadUrl.charCodeAt(i)
          if (code < 48 || code > 57) {
            if (code > 127)
              return parseManifestSizeVersionId(downloadUrl.slice(pos + 4, segEnd)) ?? null
            return null
          }
          value = value * 10 + (code - 48)
          if (value > Number.MAX_SAFE_INTEGER)
            return null
        }
        return value > 0 ? value : null
      }
    }

    pos = segEnd + 1
  }

  return null
}

export function versionIdFromDownloadUrl(downloadUrl: string | null | undefined): number | null {
  if (!downloadUrl)
    return null

  const queryIdx = downloadUrl.indexOf('?')
  if (queryIdx === -1)
    return null

  const hashIdx = downloadUrl.indexOf('#')
  if (hashIdx !== -1 && hashIdx < queryIdx)
    return null

  let schemeEnd = 0
  if (downloadUrl.startsWith('https://'))
    schemeEnd = 8
  else if (downloadUrl.startsWith('http://'))
    schemeEnd = 7

  if (schemeEnd === 0 || findValidatedOriginPrefixEnd(downloadUrl, schemeEnd, queryIdx) === -1)
    return versionIdFromDownloadUrlSlow(downloadUrl)

  return extractVersionIdFromValidatedUrl(downloadUrl, queryIdx, hashIdx)
}

export function parseManifestSizeVersionId(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value > 0 ? value : undefined
  if (typeof value !== 'string')
    return undefined

  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed))
    return undefined

  const versionId = Number.parseInt(trimmed, 10)
  return Number.isSafeInteger(versionId) && versionId > 0 ? versionId : undefined
}

export function normalizeManifestSizeFiles(files: unknown): NormalizedManifestSizeFile[] {
  if (!Array.isArray(files))
    return []

  const normalized: NormalizedManifestSizeFile[] = []
  const seen = new Set<string>()
  let lastValidOriginPrefix = ''
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    if (!file || typeof file !== 'object')
      continue

    const entry = file as ManifestSizeRequestFile
    if (typeof entry.file_hash !== 'string' || !entry.file_hash)
      continue

    const fileName = typeof entry.file_name === 'string' ? entry.file_name : null
    const downloadUrl = typeof entry.download_url === 'string' ? entry.download_url : null
    const key = `${fileName ?? ''}\u0000${entry.file_hash}\u0000${downloadUrl ?? ''}`
    if (seen.has(key))
      continue

    seen.add(key)
    let versionId: number | null = null
    if (downloadUrl) {
      const queryIdx = downloadUrl.indexOf('?')
      if (queryIdx !== -1) {
        const hashIdx = downloadUrl.indexOf('#')
        if (hashIdx === -1 || hashIdx > queryIdx) {
          if (lastValidOriginPrefix && downloadUrl.startsWith(lastValidOriginPrefix)) {
            versionId = extractVersionIdFromValidatedUrl(downloadUrl, queryIdx, hashIdx)
          }
          else {
            const schemeEnd = downloadUrl.startsWith('https://') ? 8 : (downloadUrl.startsWith('http://') ? 7 : 0)
            const prefixEnd = schemeEnd > 0 ? findValidatedOriginPrefixEnd(downloadUrl, schemeEnd, queryIdx) : -1
            if (prefixEnd !== -1) {
              if (prefixEnd <= queryIdx && downloadUrl.charCodeAt(prefixEnd - 1) === 47 /* / */)
                lastValidOriginPrefix = downloadUrl.slice(0, prefixEnd)
              versionId = extractVersionIdFromValidatedUrl(downloadUrl, queryIdx, hashIdx)
            }
            else {
              versionId = versionIdFromDownloadUrlSlow(downloadUrl)
            }
          }
        }
      }
    }
    normalized.push({
      file_name: fileName,
      file_hash: entry.file_hash,
      download_url: downloadUrl,
      version_id: versionId,
    })
  }
  return normalized
}

export function buildManifestDownloadSizeResult(
  files: NormalizedManifestSizeFile[],
  rows: ManifestSizeRow[],
): ManifestDownloadSizeResult {
  const sizesByVersionAndHash = new Map<string, number>()
  const sizesByHash = new Map<string, number>()

  for (const row of rows) {
    const size = typeof row.file_size === 'string' ? Number.parseInt(row.file_size, 10) : row.file_size
    if (!Number.isFinite(size) || size === null || size <= 0)
      continue

    if (row.version_id)
      sizesByVersionAndHash.set(`${row.version_id}:${row.file_hash}`, size)
    sizesByHash.set(row.file_hash, Math.max(sizesByHash.get(row.file_hash) ?? 0, size))
  }

  let totalSize = 0
  let knownFiles = 0
  let unknownFiles = 0
  const resultFiles = files.map((file): ManifestSizeResultFile => {
    const size = file.version_id
      ? sizesByVersionAndHash.get(`${file.version_id}:${file.file_hash}`) ?? sizesByHash.get(file.file_hash)
      : sizesByHash.get(file.file_hash)

    if (typeof size === 'number' && size > 0) {
      totalSize += size
      knownFiles += 1
      return {
        file_name: file.file_name,
        file_hash: file.file_hash,
        download_url: file.download_url,
        size,
      }
    }

    unknownFiles += 1
    return {
      file_name: file.file_name,
      file_hash: file.file_hash,
      download_url: file.download_url,
      error: 'size_unknown',
    }
  })

  return {
    totalSize,
    knownFiles,
    unknownFiles,
    files: resultFiles,
  }
}

export interface ManifestSizeLookupQuery {
  text: string
  values: [string, string] | [string, string, number | string]
}

/** A size lookup: its SQL, and its inputs for the KV plugin state. */
type ManifestSizeQuery
  = | { text: string, values: unknown[], lookup: { appId: string, versionName: string | null, versionId: number | null, files: Array<{ file_hash: string, version_id: number | null }> } }
    | { text: string, values: unknown[], versionSizes: { appId: string, versionIds: number[] } }

const MANIFEST_SIZE_REQUESTED_CTE = `
WITH requested AS MATERIALIZED (
  SELECT DISTINCT file_hash, version_id
  FROM jsonb_to_recordset($1::jsonb) AS request_files(file_hash text, version_id bigint)
  WHERE file_hash IS NOT NULL
)`

const MANIFEST_SIZE_FILE_VERSION_BRANCH = `
, allowed_versions AS MATERIALIZED (
  SELECT av.id
  FROM (
    SELECT DISTINCT version_id
    FROM requested
    WHERE version_id IS NOT NULL
  ) ids
  INNER JOIN LATERAL (
    SELECT id, app_id, deleted
    FROM public.app_versions
    WHERE id = ids.version_id
    OFFSET 0
  ) av ON av.app_id = $2 AND av.deleted = false
)
, allowed_version_rows AS MATERIALIZED (
  SELECT av.id AS version_id, rows.file_hash, rows.file_size
  FROM allowed_versions av
  CROSS JOIN LATERAL ${versionManifestSizeRowsSql('av.id')} AS rows
)
SELECT r.file_hash, av.id AS version_id, MAX(m.file_size) AS file_size
FROM requested r
INNER JOIN allowed_version_rows m ON m.version_id = r.version_id AND m.file_hash = r.file_hash
INNER JOIN allowed_versions av ON av.id = r.version_id
WHERE r.version_id IS NOT NULL
GROUP BY r.file_hash, av.id`

const MANIFEST_SIZE_FALLBACK_ID_BRANCH = `
SELECT r.file_hash, av.id AS version_id, MAX(m.file_size) AS file_size
FROM requested r
CROSS JOIN (
  SELECT id, app_id, deleted
  FROM public.app_versions
  WHERE id = $3
  OFFSET 0
) av
INNER JOIN (
  SELECT rows.file_hash, rows.file_size
  FROM ${versionManifestSizeRowsSql('$3::bigint')} AS rows
  OFFSET 0
) m ON m.file_hash = r.file_hash
WHERE r.version_id IS NULL
  AND av.app_id = $2
  AND av.deleted = false
GROUP BY r.file_hash, av.id`

// Self-contained: this branch can follow the file-version branch after UNION ALL.
const MANIFEST_SIZE_FALLBACK_NAME_BRANCH = `
SELECT r.file_hash, m.version_id, MAX(m.file_size) AS file_size
FROM requested r
INNER JOIN (
  SELECT av.id AS version_id, rows.file_hash, rows.file_size
  FROM public.app_versions av
  CROSS JOIN LATERAL ${versionManifestSizeRowsSql('av.id')} AS rows
  WHERE av.app_id = $2
    AND av.name = $3
    AND av.deleted = false
  OFFSET 0
) m ON m.file_hash = r.file_hash
WHERE r.version_id IS NULL
GROUP BY r.file_hash, m.version_id`

export function buildManifestSizeLookupQuery(
  appId: string,
  versionName: string | undefined,
  versionId: number | undefined,
  files: NormalizedManifestSizeFile[],
): ManifestSizeLookupQuery | null {
  const fallbackId = versionId ?? null
  const fallbackName = versionName && versionName.length > 0 ? versionName : null
  const hasFileVersion = files.some(file => file.version_id != null)
  const hasUnscoped = files.some(file => file.version_id == null)
  const branches: string[] = []
  if (hasFileVersion)
    branches.push(MANIFEST_SIZE_FILE_VERSION_BRANCH)
  if (hasUnscoped && fallbackId != null)
    branches.push(MANIFEST_SIZE_FALLBACK_ID_BRANCH)
  else if (hasUnscoped && fallbackName != null)
    branches.push(MANIFEST_SIZE_FALLBACK_NAME_BRANCH)
  if (branches.length === 0)
    return null

  const payload = JSON.stringify(files.map(file => ({ file_hash: file.file_hash, version_id: file.version_id })))
  let values: ManifestSizeLookupQuery['values'] = [payload, appId]
  if (hasUnscoped && fallbackId != null)
    values = [payload, appId, fallbackId]
  else if (hasUnscoped && fallbackName != null)
    values = [payload, appId, fallbackName]

  return {
    text: `${MANIFEST_SIZE_REQUESTED_CTE}\n${branches.join('\nUNION ALL\n')}`,
    values,
  }
}

export function buildManifestVersionSizesQuery(appId: string, versionIds: number[]) {
  return {
    text: `
SELECT av.id AS version_id, m.file_hash, MAX(m.file_size) AS file_size
FROM pg_catalog.unnest($1::bigint[]) AS ids(version_id)
INNER JOIN LATERAL (
  SELECT id, app_id, deleted
  FROM public.app_versions
  WHERE id = ids.version_id
  OFFSET 0
) av ON av.app_id = $2 AND av.deleted = false
CROSS JOIN LATERAL ${versionManifestSizeRowsSql('av.id')} AS m
GROUP BY av.id, m.file_hash`,
    values: [versionIds, appId] as [number[], string],
  }
}

function parseManifestFileSize(value: number | string | null): number | null {
  const size = typeof value === 'string' ? Number.parseInt(value, 10) : value
  return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null
}

// Groups whole-version rows into hash -> size maps. A version with any unknown
// size is still being backfilled and gets no map, so it is not cached.
export function buildCompleteManifestVersionSizes(rows: ManifestSizeRow[]): Map<number, Record<string, number>> {
  const sizesByVersion = new Map<number, Record<string, number> | null>()
  for (const row of rows) {
    const versionId = Number(row.version_id)
    const sizes = sizesByVersion.get(versionId)
    if (sizes === null)
      continue
    const size = parseManifestFileSize(row.file_size)
    if (size === null) {
      sizesByVersion.set(versionId, null)
      continue
    }
    if (sizes) {
      sizes[row.file_hash] = size
    }
    else {
      // Null prototype: a "__proto__" file hash must stay an own key.
      const versionSizes = Object.create(null) as Record<string, number>
      versionSizes[row.file_hash] = size
      sizesByVersion.set(versionId, versionSizes)
    }
  }

  const complete = new Map<number, Record<string, number>>()
  for (const [versionId, sizes] of sizesByVersion) {
    if (sizes)
      complete.set(versionId, sizes)
  }
  return complete
}

type ManifestSizeRowsSource = (queries: ManifestSizeQuery[]) => Promise<ManifestSizeRow[][]>

function lookupQuery(appId: string, versionName: string | undefined, versionId: number | undefined, files: NormalizedManifestSizeFile[]): ManifestSizeQuery | null {
  const query = buildManifestSizeLookupQuery(appId, versionName, versionId, files)
  if (!query)
    return null
  return {
    ...query,
    lookup: {
      appId,
      versionName: versionId == null && versionName ? versionName : null,
      versionId: versionId ?? null,
      files: files.map(file => ({ file_hash: file.file_hash, version_id: file.version_id })),
    },
  }
}

/**
 * The size lookups over the KV plugin state (pluginStateEval.ts). A bundle
 * whose manifest was never synced makes the session throw PluginStateMiss:
 * the caller then runs the SQL.
 */
function pluginStateManifestSizeRows(session: PluginStateSession): ManifestSizeRowsSource {
  return async (queries) => {
    const requestedVersions = new Set<number>()
    const requestedNames = new Set<string>()
    for (const query of queries) {
      if ('versionSizes' in query) {
        for (const versionId of query.versionSizes.versionIds)
          requestedVersions.add(versionId)
      }
      else {
        for (const file of query.lookup.files) {
          if (file.version_id !== null)
            requestedVersions.add(file.version_id)
        }
        if (query.lookup.versionId !== null)
          requestedVersions.add(query.lookup.versionId)
        if (query.lookup.versionName !== null)
          requestedNames.add(query.lookup.versionName)
      }
    }
    // One app document is already loaded. Named versions can add a version
    // document and its manifest; reject before issuing any per-version reads.
    if (requestedVersions.size + requestedNames.size * 2 + 1 > MAX_PLUGIN_STATE_DOCUMENTS)
      throw new PluginStateMiss('manifest request exceeds document budget')
    const results: ManifestSizeRow[][] = []
    for (const query of queries) {
      const manifests = new Map<number, PluginStateManifestDoc | null>()
      const load = async (versionId: number) => {
        if (!manifests.has(versionId))
          manifests.set(versionId, await session.manifest(versionId))
      }
      if ('versionSizes' in query) {
        for (const versionId of query.versionSizes.versionIds)
          await load(versionId)
        results.push(evalManifestVersionSizes(query.versionSizes.appId, query.versionSizes.versionIds, manifests))
        continue
      }
      const { appId, versionName, versionId, files } = query.lookup
      for (const file of files) {
        if (file.version_id != null)
          await load(file.version_id)
      }
      let fallback: Parameters<typeof evalManifestSizeLookup>[2] = null
      const hasUnscopedFiles = files.some(file => file.version_id == null)
      if (hasUnscopedFiles && versionId != null) {
        await load(versionId)
        fallback = { versionId }
      }
      else if (hasUnscopedFiles && versionName != null) {
        const version = await session.versionByName(versionName)
        if (version && version.deleted === false)
          await load(version.id)
        fallback = { versionName, version }
      }
      results.push(evalManifestSizeLookup(appId, files, fallback, manifests))
    }
    return results
  }
}

async function queryManifestSizeRows(c: Context, queries: Array<{ text: string, values: unknown[] }>): Promise<ManifestSizeRow[][]> {
  const pgClient = await getPgClient(c, true)
  try {
    // Hyperdrive clients hold one connection, so run the lookups in sequence.
    const results: ManifestSizeRow[][] = []
    for (const query of queries) {
      const result = await pgClient.query<ManifestSizeRow>(query.text, query.values)
      results.push(result.rows)
    }
    return results
  }
  finally {
    await closeClient(c, pgClient)
  }
}

export async function getManifestDownloadSize(
  c: Context,
  appId: string,
  versionName: string | undefined,
  versionId: number | undefined,
  filesInput: unknown,
  deviceId?: string,
): Promise<ManifestDownloadSizeResult> {
  if (Array.isArray(filesInput) && filesInput.length > MAX_MANIFEST_SIZE_FILES)
    throw simpleError('too_many_files', `Manifest size requests support up to ${MAX_MANIFEST_SIZE_FILES} files`, { max: MAX_MANIFEST_SIZE_FILES, count: filesInput.length })
  if (shouldUsePluginState(c, appId, deviceId ?? '')) {
    try {
      // A complete size map answers without loading even the app document.
      // Open the state session only when the request actually needs KV rows.
      const rowsSource: ManifestSizeRowsSource = async (queries) => {
        const session = await startPluginStateRequest(c, appId, deviceId ?? '')
        if (!session)
          throw new PluginStateMiss('manifest size state not available')
        return pluginStateManifestSizeRows(session)(queries)
      }
      const result = await computeManifestDownloadSize(c, appId, versionName, versionId, filesInput, rowsSource, { path: MANIFEST_SIZES_KV_CACHE_PATH, ttlSeconds: MANIFEST_SIZES_KV_CACHE_TTL_SECONDS, tags: [pluginStateAppCacheTag(appId)] })
      markPluginStateServed(c)
      c.header('X-Plugin-State', 'kv')
      return result
    }
    catch (error) {
      if (!isPluginStateMiss(error))
        throw error
      abandonPluginStateRequest(c)
    }
  }
  return computeManifestDownloadSize(c, appId, versionName, versionId, filesInput, queries => queryManifestSizeRows(c, queries))
}

interface ManifestSizeCacheOptions {
  path: string
  ttlSeconds: number
  tags?: string[]
}

function buildManifestDownloadSizeResultFromCachedMap(
  files: NormalizedManifestSizeFile[],
  sizes: Record<string, number>,
): ManifestDownloadSizeResult {
  let totalSize = 0
  let knownFiles = 0
  let unknownFiles = 0
  const resultFiles = new Array<ManifestSizeResultFile>(files.length)

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    const size = Object.hasOwn(sizes, file.file_hash) ? sizes[file.file_hash] : undefined
    if (typeof size === 'number' && size > 0) {
      totalSize += size
      knownFiles += 1
      resultFiles[i] = {
        file_name: file.file_name,
        file_hash: file.file_hash,
        download_url: file.download_url,
        size,
      }
    }
    else {
      unknownFiles += 1
      resultFiles[i] = {
        file_name: file.file_name,
        file_hash: file.file_hash,
        download_url: file.download_url,
        error: 'size_unknown',
      }
    }
  }

  return {
    totalSize,
    knownFiles,
    unknownFiles,
    files: resultFiles,
  }
}

function materializeCachedSizeRows(cachedMaps: Map<number, Record<string, number>>): ManifestSizeRow[] {
  const rows: ManifestSizeRow[] = []
  for (const [id, sizes] of cachedMaps) {
    for (const fileHash in sizes) {
      if (Object.hasOwn(sizes, fileHash))
        rows.push({ file_hash: fileHash, version_id: id, file_size: sizes[fileHash] })
    }
  }
  return rows
}

async function computeManifestDownloadSize(
  c: Context,
  appId: string,
  versionName: string | undefined,
  versionId: number | undefined,
  filesInput: unknown,
  rowsSource: ManifestSizeRowsSource,
  cacheOptions: ManifestSizeCacheOptions = { path: MANIFEST_SIZES_CACHE_PATH, ttlSeconds: MANIFEST_SIZES_CACHE_TTL_SECONDS },
): Promise<ManifestDownloadSizeResult> {
  const files = normalizeManifestSizeFiles(filesInput)
  if (files.length === 0) {
    return {
      totalSize: 0,
      knownFiles: 0,
      unknownFiles: 0,
      files: [],
    }
  }

  const scopedVersionSet = new Set<number>()
  let hasUnscopedFiles = false
  for (let i = 0; i < files.length; i++) {
    const fileVersionId = files[i].version_id
    if (fileVersionId == null)
      hasUnscopedFiles = true
    else
      scopedVersionSet.add(fileVersionId)
  }
  const scopedVersionIds = [...scopedVersionSet]
  if (scopedVersionIds.length > MAX_MANIFEST_SIZE_VERSIONS)
    throw simpleError('too_many_versions', `Manifest size requests support files of up to ${MAX_MANIFEST_SIZE_VERSIONS} bundles`, { max: MAX_MANIFEST_SIZE_VERSIONS, count: scopedVersionIds.length })
  if (scopedVersionIds.length === 0 || scopedVersionIds.length > MANIFEST_SIZES_MAX_CACHED_VERSIONS) {
    const lookup = lookupQuery(appId, versionName, versionId, files)
    if (!lookup)
      return buildManifestDownloadSizeResult(files, [])
    const [rows] = await rowsSource([lookup])
    return buildManifestDownloadSizeResult(files, rows)
  }

  // Download URLs carry the bundle id, so plugin requests are almost always
  // scoped to one version: serve its hash -> size map from Cache API.
  const helper = new CacheHelper(c)
  const cacheKeys = new Map(scopedVersionIds.map(id => [id, helper.buildRequest(cacheOptions.path, { app_id: appId, version_id: String(id) })]))
  const cachedSizes = await Promise.all(scopedVersionIds.map(id => helper.matchJson<unknown>(cacheKeys.get(id)!)))

  const cachedMaps = new Map<number, Record<string, number>>()
  const missingVersionIds: number[] = []
  for (let i = 0; i < scopedVersionIds.length; i++) {
    const id = scopedVersionIds[i]
    const sizes = cachedSizes[i]
    if (!isCompleteCachedSizeMap(sizes)) {
      missingVersionIds.push(id)
      continue
    }
    cachedMaps.set(id, sizes)
  }

  const queries: ManifestSizeQuery[] = []
  if (missingVersionIds.length > 0)
    queries.push({ ...buildManifestVersionSizesQuery(appId, missingVersionIds), versionSizes: { appId, versionIds: missingVersionIds } })
  const unscopedLookup = hasUnscopedFiles
    ? lookupQuery(appId, versionName, versionId, files.filter(file => file.version_id == null))
    : null
  if (unscopedLookup)
    queries.push(unscopedLookup)
  if (queries.length === 0) {
    if (scopedVersionIds.length === 1) {
      const sizes = cachedMaps.get(scopedVersionIds[0])
      if (sizes)
        return buildManifestDownloadSizeResultFromCachedMap(files, sizes)
    }
    return buildManifestDownloadSizeResult(files, materializeCachedSizeRows(cachedMaps))
  }

  const rows = materializeCachedSizeRows(cachedMaps)
  const results = await rowsSource(queries)
  if (missingVersionIds.length > 0) {
    const versionRows = results[0]
    for (const [id, sizes] of buildCompleteManifestVersionSizes(versionRows)) {
      const cacheKey = cacheKeys.get(id)
      if (cacheKey)
        await backgroundTask(c, helper.putJson(cacheKey, sizes, cacheOptions.ttlSeconds, { tags: cacheOptions.tags }))
    }
  }
  for (const result of results)
    rows.push(...result)
  return buildManifestDownloadSizeResult(files, rows)
}

function isCompleteCachedSizeMap(value: unknown): value is Record<string, number> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const record = value as Record<string, unknown>
  for (const key in record) {
    if (!Object.hasOwn(record, key))
      continue
    const size = record[key]
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0)
      return false
  }
  return true
}
