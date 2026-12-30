import type { manifestType } from '../utils'
import type { OptionsUpload } from './upload_interface'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { platform as osPlatform } from 'node:os'
import { extname, join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants as zlibConstants } from 'node:zlib'
import { parse } from '@std/semver'
// @ts-expect-error - No type definitions available for micromatch
import * as micromatch from 'micromatch'
import * as tus from 'tus-js-client'
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { encryptSource } from '../api/crypto'
import { createRsaV4Signer, signChecksumsBatch } from '../api/rsa-pool'
import { CliUserError } from '../shared/cli-user-error'
import { isTransientNetworkError } from '../shared/network-error'
import { defaultCpuConcurrency, runWorkerPool } from '../shared/worker-pool'
import { appAddHintMessage, BROTLI_MIN_UPDATER_VERSION_V5, BROTLI_MIN_UPDATER_VERSION_V6, BROTLI_MIN_UPDATER_VERSION_V7, deltaManifestTooLargeMessage, findProjectRoot, formatVerboseError, generateManifest, getContentType, getInstalledVersion, isAppNotFoundError, isDeprecatedPluginVersion, MAX_MANIFEST_ENTRIES, TUS_UPLOAD_RETRY_DELAYS } from '../utils'
import type { ChecksumSignatureFormat } from './checksum-signature'
import type { ManifestUploadRequestEntry, ResolvedManifestUpload, ResolvedManifestUploadEntry } from './manifest-upload'
import type { ManifestPayloadCache } from './manifest-payload-cache'
import { getUploadCancelSignal } from './background-upload'
import { getUploadReporter } from './reporter'
import { getManifestUploadAbandonError, ManifestUploadAbandonController, ManifestUploadAbandonError, parseManifestUploadAbandonBody } from './upload-abandon-error'

const log = {
  info: (message: string) => getUploadReporter().info(message),
  warn: (message: string) => getUploadReporter().warn(message),
  error: (message: string) => getUploadReporter().error(message),
}

const RETRYABLE_EXISTENCE_CHECK_HTTP_STATUSES = new Set([429, 502, 503, 504])

/** Upper bound for Retry-After on manifest existence probes (seconds or HTTP-date). */
const EXISTENCE_CHECK_MAX_RETRY_AFTER_DELAY_MS = 30_000

/**
 * Files up to this size are sent inside the TUS create request (one request, not two).
 * Almost every file of a web build is smaller. Bigger ones keep POST then PATCH: when a create
 * drops or its reply is lost, there is no URL to resume from and the whole file is sent again.
 */
const SINGLE_REQUEST_UPLOAD_MAX_BYTES = 256 * 1024

function isRetryableExistenceCheckHttpStatus(status: number): boolean {
  return RETRYABLE_EXISTENCE_CHECK_HTTP_STATUSES.has(status)
}

function capExistenceCheckRetryAfterDelayMs(delayMs: number): number {
  return Math.min(delayMs, EXISTENCE_CHECK_MAX_RETRY_AFTER_DELAY_MS)
}

function getExistenceCheckRetryDelayMs(response: Response, retryDelays: readonly number[], attempt: number): number | undefined {
  const scheduledDelay = retryDelays[attempt]
  if (scheduledDelay === undefined)
    return undefined
  if (response.status !== 429)
    return scheduledDelay
  const retryAfter = response.headers.get('Retry-After')?.trim()
  if (!retryAfter)
    return scheduledDelay
  if (/^\d+$/.test(retryAfter)) {
    const retryAfterSeconds = Number(retryAfter)
    const retryAfterMs = retryAfterSeconds * 1000
    if (Number.isSafeInteger(retryAfterSeconds) && Number.isFinite(retryAfterMs))
      return capExistenceCheckRetryAfterDelayMs(retryAfterMs)
  }
  const retryAt = Date.parse(retryAfter)
  if (Number.isFinite(retryAt)) {
    const waitMs = retryAt - Date.now()
    if (waitMs >= 0)
      return capExistenceCheckRetryAfterDelayMs(waitMs)
  }
  return scheduledDelay
}

/** Ends early when the upload is cancelled: the next request then fails at once instead of being sent. */
function waitBeforeRetry(delayMs: number, signal: AbortSignal | undefined): Promise<void> {
  // An abort that already happened fires no event.
  if (signal?.aborted)
    return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, delayMs)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

function manifestExistenceCheckHttpError(status: number): CliUserError {
  return new CliUserError(`Cannot check whether manifest file exists (HTTP ${status})`, { status })
}

type ExistenceProbeResult
  = | { kind: 'missing' }
    | { kind: 'exists', receipt?: string }
    | { kind: 'method_not_supported' }

async function discardResponseBody(response: Response): Promise<void> {
  // An unread body keeps the socket busy and, for GET, may stream a whole file.
  await response.body?.cancel().catch(() => undefined)
}

/**
 * Node's fetch closes the connection after every HTTP/1.1 HEAD, so each check would open a new one.
 * Undici's `reset: false` keeps it open. Requests still go through fetch's own global dispatcher
 * (proxy, certificates). Undefined where there is none (Bun, Workers): fetch then runs as usual.
 */
function keepAliveHeadOptions(): object | undefined {
  // Undici 8 (Node 26) reads its dispatcher from a second symbol.
  const version = Number.parseInt(globalThis.process?.versions?.undici ?? '') >= 8 ? 2 : 1
  const dispatcher = (globalThis as any)[Symbol.for(`undici.globalDispatcher.${version}`)]
  if (!dispatcher)
    return undefined
  return { dispatcher: { dispatch: (options: object, handler: unknown) => dispatcher.dispatch({ ...options, reset: false }, handler) } }
}

async function probeUploadTarget(url: URL, method: 'HEAD' | 'GET'): Promise<ExistenceProbeResult> {
  const retryDelays = TUS_UPLOAD_RETRY_DELAYS.slice(0, 3)
  const signal = getUploadCancelSignal()

  for (let attempt = 0; ; attempt++) {
    url.searchParams.set('nocache', `${Date.now()}`)
    try {
      const response = await fetch(url.toString(), {
        signal,
        method,
        redirect: 'manual',
        headers: buildCliRequestHeaders({ 'cache-control': 'no-cache' }),
        // Retries use plain fetch, in case the server cannot reuse a connection after HEAD.
        ...(method === 'HEAD' && attempt === 0 ? keepAliveHeadOptions() : undefined),
      })
      await discardResponseBody(response)
      if (response.status === 404)
        return { kind: 'missing' }
      if (method === 'HEAD' && (response.status === 405 || response.status === 501))
        return { kind: 'method_not_supported' }
      if (!response.ok) {
        const retryDelay = isRetryableExistenceCheckHttpStatus(response.status)
          ? getExistenceCheckRetryDelayMs(response, retryDelays, attempt)
          : undefined
        if (retryDelay !== undefined) {
          if (retryDelay > 0)
            await waitBeforeRetry(retryDelay, signal)
          continue
        }
        throw manifestExistenceCheckHttpError(response.status)
      }
      return {
        kind: 'exists',
        receipt: response.headers.get('X-Capgo-Manifest-Size-Receipt') ?? undefined,
      }
    }
    catch (error) {
      const retryDelay = retryDelays[attempt]
      if (signal?.aborted || !isTransientNetworkError(error) || retryDelay === undefined)
        throw error
      if (retryDelay > 0)
        await waitBeforeRetry(retryDelay, signal)
    }
  }
}

/**
 * Fallback existence check for servers that answer `upload_if_doesnt_exist`
 * instead of deciding `reuse` themselves. Uses HEAD (metadata only) and falls
 * back to GET only when HEAD is not supported or carries no size receipt.
 */
export async function fileExistsAtUploadTarget(existenceCheckUrlPrefix: string, filename: string): Promise<{ exists: boolean, receipt?: string }> {
  const url = new URL(`${existenceCheckUrlPrefix}${encodeURIComponent(filename)}`)
  const head = await probeUploadTarget(url, 'HEAD')
  if (head.kind === 'missing')
    return { exists: false }
  if (head.kind === 'exists' && head.receipt)
    return { exists: true, receipt: head.receipt }

  const get = await probeUploadTarget(url, 'GET')
  if (get.kind === 'exists')
    return { exists: true, receipt: get.receipt ?? (head.kind === 'exists' ? head.receipt : undefined) }
  return { exists: false }
}

const brotliCompressAsync = promisify(brotliCompress)

// Minimum size for Brotli compression according to RFC
// Files smaller than this won't be compressed with Brotli
const BROTLI_MIN_SIZE = 8192

/**
 * Brotli quality 6 trades a modest compressed-size increase (~7-10% on JS/CSS/WASM
 * vs libbrotli's default quality 11) for ~50x-140x faster delta upload compression.
 */
export const DELTA_BROTLI_QUALITY = 6

/**
 * Extensions whose formats are already strongly compressed, so running Brotli
 * wastes CPU and rarely meets the size-savings threshold. Compressible binaries
 * and media (.wasm, .svg, .ttf, .otf, .bmp, .wav, .png, .webp) are intentionally
 * excluded so flat/UI PNG/WebP and vector/uncompressed assets still benefit.
 */
export const PRECOMPRESSED_BROTLI_EXTENSIONS = new Set([
  // Images (PNG/WebP intentionally omitted — UI PNG/WebP assets still shrink meaningfully under Brotli)
  '.jpg',
  '.jpeg',
  '.avif',
  '.gif',
  // Fonts (WOFF2 is already Brotli-compressed)
  '.woff2',
  // Video
  '.mp4',
  '.m4v',
  '.webm',
  '.mov',
  // Audio
  '.mp3',
  '.aac',
  '.ogg',
  '.m4a',
  '.flac',
  // Already-compressed archives and streams
  '.zip',
  '.gz',
  '.tgz',
  '.br',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
])

export type BrotliExcludeMatcher = (filePath: string) => boolean
type BrotliCompressBuffer = (buffer: Buffer, fileSize: number) => Promise<Buffer>

async function compressBufferWithBrotli(buffer: Buffer, fileSize: number): Promise<Buffer> {
  return brotliCompressAsync(buffer, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: DELTA_BROTLI_QUALITY,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: fileSize,
    },
  })
}

// Check if the updater version supports .br extension
async function getUpdaterVersion(uploadOptions: OptionsUpload): Promise<{ version: string | null, supportsBrotliV2: boolean }> {
  const root = findProjectRoot()
  const updaterVersion = await getInstalledVersion('@capgo/capacitor-updater', root, uploadOptions.packageJson)
  let coerced
  try {
    coerced = updaterVersion ? parse(updaterVersion) : undefined
  }
  catch {
    coerced = undefined
  }

  if (!updaterVersion || !coerced)
    return { version: null, supportsBrotliV2: false }

  // Brotli is supported in updater versions >= 5.10.0 (v5), >= 6.25.0 (v6) or >= 7.0.35 (v7)
  const supportsBrotliV2 = !isDeprecatedPluginVersion(coerced, undefined, undefined, BROTLI_MIN_UPDATER_VERSION_V7)

  return { version: `${coerced.major}.${coerced.minor}.${coerced.patch}`, supportsBrotliV2 }
}

/** Parse a comma-separated `noBrotliPatterns` string into trimmed, non-empty glob patterns. */
export function parseNoBrotliPatterns(noBrotliPatterns?: string): string[] {
  if (!noBrotliPatterns) {
    return []
  }

  return noBrotliPatterns.split(',').map(p => p.trim()).filter(p => !!p)
}

/** Compile `noBrotliPatterns` once per batch into a reusable matcher function. */
export function compileNoBrotliMatcher(noBrotliPatterns?: string | readonly string[]): BrotliExcludeMatcher | null {
  const patterns = typeof noBrotliPatterns === 'string'
    ? parseNoBrotliPatterns(noBrotliPatterns)
    : noBrotliPatterns
  if (!patterns || patterns.length === 0) {
    return null
  }

  return micromatch.matcher([...patterns]) as BrotliExcludeMatcher
}

// Check if a file should be excluded from brotli compression
export function shouldExcludeFromBrotli(
  filePath: string,
  noBrotliPatterns?: string | readonly string[] | BrotliExcludeMatcher,
): boolean {
  if (!noBrotliPatterns) {
    return false
  }
  if (typeof noBrotliPatterns === 'function') {
    return noBrotliPatterns(filePath)
  }

  const patterns = typeof noBrotliPatterns === 'string'
    ? parseNoBrotliPatterns(noBrotliPatterns)
    : noBrotliPatterns
  if (patterns.length === 0) {
    return false
  }

  return micromatch.isMatch(filePath, patterns)
}

// Function to determine if a file should use Brotli compression (for version >= 7.0.37)
export async function shouldUseBrotli(
  filePath: string,
  filePathUnix: string,
  options: OptionsUpload,
  compiledNoBrotliPatterns?: string | readonly string[] | BrotliExcludeMatcher | null,
  compressBuffer: BrotliCompressBuffer = compressBufferWithBrotli,
): Promise<{ buffer: Buffer, useBrotli: boolean }> {
  const originalBuffer = await readFile(filePath)
  const fileSize = originalBuffer.length

  if (fileSize === 0) {
    // Empty files - just return the original content (which is empty)
    return { buffer: originalBuffer, useBrotli: false }
  }

  // Skip brotli for files smaller than RFC minimum size
  if (fileSize < BROTLI_MIN_SIZE) {
    // Don't compress small files - just return the original content
    return { buffer: originalBuffer, useBrotli: false }
  }

  // Skip brotli for already-compressed binary formats
  if (PRECOMPRESSED_BROTLI_EXTENSIONS.has(extname(filePathUnix).toLowerCase())) {
    return { buffer: originalBuffer, useBrotli: false }
  }

  // Skip brotli if file matches exclusion patterns
  if (compiledNoBrotliPatterns !== null) {
    const noBrotliPatterns = compiledNoBrotliPatterns ?? options.noBrotliPatterns
    if (shouldExcludeFromBrotli(filePathUnix, noBrotliPatterns)) {
      // Don't compress excluded files - just return the original content
      return { buffer: originalBuffer, useBrotli: false }
    }
  }

  try {
    // Try Brotli compression
    const compressedBuffer = await compressBuffer(originalBuffer, fileSize)

    // If compression isn't effective, don't use Brotli and don't compress
    if (compressedBuffer.length >= fileSize - 10) {
      return { buffer: originalBuffer, useBrotli: false }
    }

    // Brotli compression worked well
    return { buffer: compressedBuffer, useBrotli: true }
  }
  catch (error) {
    log.warn(`Brotli compression failed for ${filePath}: ${error}, using original file`)
    return { buffer: originalBuffer, useBrotli: false }
  }
}

/**
 * Build the delta manifest (per-file sha256, optionally signed with the v2 key).
 * Local only: shared by the online delta upload and the offline `bundle zip --delta-pack`.
 * V4 hashes also sign the encrypted bytes, so `prepareManifestUploadEntries` signs them once those bytes exist.
 */
export async function generateDeltaManifest(
  path: string,
  encryptionMethod: 'none' | 'v2' | 'v1',
  finalKeyData: string,
  checksumSignature: boolean | ChecksumSignatureFormat = false,
): Promise<manifestType> {
  const signatureFormat: ChecksumSignatureFormat = checksumSignature === true ? 'v3' : checksumSignature === false ? 'v2' : checksumSignature
  const spinner = getUploadReporter().spinner()
  spinner.start(encryptionMethod !== 'v2' ? 'Generating the update manifest' : `Generating the update manifest with ${signatureFormat.toUpperCase()} encryption`)
  const manifest = await generateManifest(path)

  if (encryptionMethod === 'v2' && signatureFormat !== 'v4') {
    const signedHashes = await signChecksumsBatch(
      signatureFormat === 'v3' ? 'v3' : 'v2',
      manifest.map(file => file.hash),
      finalKeyData,
    )
    for (let i = 0; i < manifest.length; i++) {
      // Use V3 for new plugin versions, V2 for old versions
      manifest[i]!.hash = signedHashes[i]!
    }
  }

  spinner.stop('Manifest generated successfully')
  return manifest
}

function convertToUnixPath(windowsPath: string): string {
  if (osPlatform() !== 'win32') {
    return windowsPath
  }
  const normalizedPath = win32.normalize(windowsPath)
  return normalizedPath.split(win32.sep).join(posix.sep)
}

export interface PartialEncryptionOptions {
  sessionKey: Buffer
  ivSessionKey: string
  /**
   * RSA private key for V4 file hashes (updater 9+ and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+). When set, each manifest hash must still be the
   * plain SHA-256 and is replaced by a signature over that digest and the SHA-256 of the uploaded bytes.
   */
  checksumV4PrivateKey?: string
}

/** Plain SHA-256 of manifest entries whose hash was replaced by a V4 signature, so a second preparation signs the same digest. */
const v4PlainHashes = new WeakMap<manifestType[number], string>()

interface PreparedPartialPayload {
  buffer: Buffer
  fileName: string
  compression: 'none' | 'brotli'
  uploadedBytesSha256: string
  uploadedBytesSize: number
  /** Original file path when `buffer` is byte-identical to disk (unencrypted and uncompressed). */
  sourcePath?: string
}

export class PartialUploadValidationError extends CliUserError {
  constructor(message: string) {
    super(message)
    this.name = 'PartialUploadValidationError'
  }
}

async function validatePartialUpload(manifest: manifestType, options: OptionsUpload) {
  const { version, supportsBrotliV2 } = await getUpdaterVersion(options)
  if (!supportsBrotliV2) {
    throw new PartialUploadValidationError(`Your project is using an older version of @capgo/capacitor-updater (${version || 'unknown'}). To use Delta updates, please upgrade to version ${BROTLI_MIN_UPDATER_VERSION_V5} (v5), ${BROTLI_MIN_UPDATER_VERSION_V6} (v6) or ${BROTLI_MIN_UPDATER_VERSION_V7} (v7) or higher.`)
  }

  if (options.disableBrotli) {
    log.info('Brotli compression disabled by user request')
  }
  else if (options.noBrotliPatterns) {
    log.info(`Files matching patterns (${options.noBrotliPatterns}) will be excluded from brotli compression`)
  }

  const filesWithSpaces = manifest.filter(file => file.file.includes(' '))
  if (filesWithSpaces.length > 0)
    throw new PartialUploadValidationError(`Files with spaces in their names (${filesWithSpaces.map(f => f.file).join(', ')}). Please rename the files.`)
  if (manifest.length > MAX_MANIFEST_ENTRIES)
    throw new PartialUploadValidationError(deltaManifestTooLargeMessage(manifest.length))
}

async function preparePartialPayload(
  file: manifestType[number],
  path: string,
  encryptionOptions: PartialEncryptionOptions | undefined,
  options: OptionsUpload,
  compiledNoBrotliPatterns?: string | readonly string[] | BrotliExcludeMatcher | null,
): Promise<PreparedPartialPayload> {
  const finalFilePath = join(path, file.file)
  const filePathUnix = convertToUnixPath(file.file)
  const transformed = options.disableBrotli
    ? { buffer: await readFile(finalFilePath), useBrotli: false }
    : await shouldUseBrotli(finalFilePath, filePathUnix, options, compiledNoBrotliPatterns)
  const buffer = encryptionOptions
    ? encryptSource(transformed.buffer, encryptionOptions.sessionKey, encryptionOptions.ivSessionKey)
    : transformed.buffer
  const fileName = transformed.useBrotli ? `${filePathUnix}.br` : filePathUnix
  return {
    buffer,
    fileName,
    compression: transformed.useBrotli ? 'brotli' : 'none',
    uploadedBytesSha256: createHash('sha256').update(buffer).digest('hex'),
    uploadedBytesSize: buffer.byteLength,
    sourcePath: !encryptionOptions && !transformed.useBrotli ? finalFilePath : undefined,
  }
}

export async function prepareManifestUploadEntries(
  manifest: manifestType,
  path: string,
  encryptionOptions: PartialEncryptionOptions | undefined,
  options: OptionsUpload,
  /** Receives the exact bytes the delta upload would send for each entry, in manifest order (used by the offline delta pack). */
  onPayload?: (entry: ManifestUploadRequestEntry, uploadedBytes: Buffer) => void | Promise<void>,
  /** Keeps the prepared bytes on disk so `uploadPartial` does not compress and encrypt them again. */
  payloadCache?: ManifestPayloadCache,
): Promise<ManifestUploadRequestEntry[]> {
  await validatePartialUpload(manifest, options)
  if (manifest.length === 0)
    throw new CliUserError('Cannot request a manifest upload for an empty manifest')

  // onPayload consumers expect manifest order; hold early finishers until their turn.
  const ready = new Map<number, { entry: ManifestUploadRequestEntry, buffer: Buffer }>()
  let nextToEmit = 0
  let emitChain: Promise<void> = Promise.resolve()
  const emitReady = () => {
    emitChain = emitChain.then(async () => {
      while (ready.has(nextToEmit)) {
        const { entry, buffer } = ready.get(nextToEmit)!
        ready.delete(nextToEmit)
        nextToEmit++
        await onPayload!(entry, buffer)
      }
    })
    return emitChain
  }

  const noBrotliMatcher = options.disableBrotli ? null : compileNoBrotliMatcher(options.noBrotliPatterns)
  const v4Signer = encryptionOptions?.checksumV4PrivateKey
    ? createRsaV4Signer(encryptionOptions.checksumV4PrivateKey, manifest.length)
    : undefined

  try {
    return await runWorkerPool(manifest.length, defaultCpuConcurrency(), async (id) => {
      const file = manifest[id]!
      const payload = await preparePartialPayload(file, path, encryptionOptions, options, noBrotliMatcher)
      if (v4Signer) {
        const plainHash = v4PlainHashes.get(file) ?? file.hash
        v4PlainHashes.set(file, plainHash)
        file.hash = await v4Signer.sign(plainHash, payload.uploadedBytesSha256)
      }
      const entry: ManifestUploadRequestEntry = {
        id,
        file_name: payload.fileName,
        compression: payload.compression,
        file_hash: file.hash,
        uploaded_bytes_sha256: payload.uploadedBytesSha256,
        uploaded_bytes_size: payload.uploadedBytesSize,
      }
      if (payloadCache) {
        const cachedPayload = {
          fileName: payload.fileName,
          compression: payload.compression,
          uploadedBytesSha256: payload.uploadedBytesSha256,
          uploadedBytesSize: payload.uploadedBytesSize,
        }
        if (payload.sourcePath !== undefined)
          payloadCache.setSource(id, cachedPayload, payload.sourcePath)
        else
          await payloadCache.set(id, cachedPayload, payload.buffer)
      }
      if (onPayload) {
        ready.set(id, { entry, buffer: payload.buffer })
        await emitReady()
      }
      return entry
    })
  }
  finally {
    await v4Signer?.close()
  }
}

function assertPreparedPayloadMatches(entry: ResolvedManifestUploadEntry, payload: Omit<PreparedPartialPayload, 'buffer'>) {
  if (
    entry.request.file_name !== payload.fileName
    || entry.request.compression !== payload.compression
    || entry.request.uploaded_bytes_sha256 !== payload.uploadedBytesSha256
    || entry.request.uploaded_bytes_size !== payload.uploadedBytesSize
  ) {
    throw new CliUserError(`Manifest file changed while preparing the upload: ${entry.request.file_name}`)
  }
}

export function buildPartialUploadHeaders(manifestUploadEntry: ResolvedManifestUploadEntry): Record<string, string> {
  return buildCliRequestHeaders({
    [manifestUploadEntry.uploadAuthorization!.headerName]: manifestUploadEntry.uploadAuthorization!.value,
  })
}

export async function uploadPartial(
  apikey: string,
  manifest: manifestType,
  path: string,
  appId: string,
  orgId: string,
  encryptionOptions: PartialEncryptionOptions | undefined,
  options: OptionsUpload,
  manifestUpload: ResolvedManifestUpload,
  /** Bytes prepared by `prepareManifestUploadEntries`; entries missing from it are prepared again. */
  payloadCache?: ManifestPayloadCache,
  /** Filled with delta upload details that `App Uploaded` reports. */
  telemetry?: { deltaFiles?: number, deltaBrotliFiles?: number, deltaUploadSeconds?: number },
): Promise<any[] | null> {
  const spinner = getUploadReporter().spinner()
  spinner.start('Preparing delta update with TUS protocol')
  const startTime = performance.now()
  // Determine if user explicitly requested delta updates. Read the flag captured
  // before `options.delta` was mutated by the instant-update auto-enable, so an
  // auto-enabled delta degrades to a full upload instead of aborting.
  const userRequestedDelta = !!options.userRequestedDelta

  if (manifestUpload.entries.length !== manifest.length)
    throw new CliUserError('Manifest upload authorization does not match the local manifest')

  let uploadedFiles = 0
  const totalFiles = manifest.length
  const brFilesCount = manifestUpload.entries.filter(entry => entry.request.compression === 'brotli').length
  const abandonController = new ManifestUploadAbandonController()
  let sendBytesInCreate = true

  try {
    spinner.message(`Uploading ${totalFiles} files using TUS protocol`)

    // The caller logs why it cancelled; this error only ends the pool.
    getUploadCancelSignal()?.addEventListener('abort', () => {
      void abandonController.abandon(new ManifestUploadAbandonError('all', 'Upload cancelled'))
    }, { once: true })

    // Only files that are really uploaded need their bytes; reuse and existing files never read them.
    const noBrotliMatcher = options.disableBrotli ? null : compileNoBrotliMatcher(options.noBrotliPatterns)
    const loadUploadBytes = async (file: manifestType[number], manifestUploadEntry: ResolvedManifestUploadEntry): Promise<Buffer> => {
      const cached = payloadCache?.get(manifestUploadEntry.request.id)
      if (cached) {
        const bytes = await payloadCache!.read(manifestUploadEntry.request.id)
        if (bytes) {
          assertPreparedPayloadMatches(manifestUploadEntry, cached)
          return bytes
        }
      }
      const payload = await preparePartialPayload(file, path, encryptionOptions, options, noBrotliMatcher)
      assertPreparedPayloadMatches(manifestUploadEntry, payload)
      return payload.buffer
    }

    // Helper function to upload a single file
    const uploadFile = async (file: manifestType[number], index: number) => {
      abandonController.throwIfAbandoned()
      const filePathUnix = convertToUnixPath(file.file)

      const manifestUploadEntry = manifestUpload.entries[index]!
      if (manifestUploadEntry.request.file_hash !== file.hash)
        throw new CliUserError(`Manifest upload authorization does not match the local manifest entry ${index}`)

      const uploadPathUnix = manifestUploadEntry.request.file_name
      const filename = manifestUploadEntry.s3Path

      if (manifestUploadEntry.action === 'reuse') {
        uploadedFiles++
        return {
          file_name: uploadPathUnix,
          s3_path: filename,
          file_hash: file.hash,
          file_size_receipt: manifestUploadEntry.fileSizeReceipt,
        }
      }

      // Follow the server-selected action and existence-check target.
      let existing: Awaited<ReturnType<typeof fileExistsAtUploadTarget>> = { exists: false }
      if (manifestUploadEntry.action === 'upload_if_doesnt_exist') {
        try {
          existing = await fileExistsAtUploadTarget(manifestUploadEntry.uploadTarget!.existence_check_url_prefix, filename)
        }
        catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          throw new Error(`Cannot check whether delta file exists: ${filePathUnix}: ${reason}`, { cause: error })
        }
      }
      abandonController.throwIfAbandoned()
      if (existing.exists) {
        uploadedFiles++
        return {
          file_name: uploadPathUnix,
          s3_path: filename,
          file_hash: file.hash,
          file_size_receipt: existing.receipt,
        }
      }

      const finalBuffer = await loadUploadBytes(file, manifestUploadEntry)
      abandonController.throwIfAbandoned()

      return new Promise((resolve, reject) => {
        spinner.message(`Prepare upload delta file: ${filePathUnix}`)
        // Get the MIME type for this file (based on original filename, not the R2 path)
        const filetype = getContentType(uploadPathUnix)
        const uploadHeaders = buildPartialUploadHeaders(manifestUploadEntry)
        const upload = new tus.Upload(finalBuffer as any, {
          endpoint: manifestUploadEntry.uploadTarget!.upload_url,
          chunkSize: options.tusChunkSize,
          retryDelays: [...TUS_UPLOAD_RETRY_DELAYS],
          // Empty files already take a single request.
          uploadDataDuringCreation: sendBytesInCreate
            && finalBuffer.length > 0
            && finalBuffer.length <= Math.min(SINGLE_REQUEST_UPLOAD_MAX_BYTES, options.tusChunkSize ?? Infinity),
          onShouldRetry(error) {
            const status = error.originalResponse?.getStatus() ?? 0
            // tus-js-client's own rule: every failure except a 4xx other than 409 and 423.
            const retryable = status < 400 || status >= 500 || status === 409 || status === 423
            if (!upload.options.uploadDataDuringCreation || error.originalRequest.getMethod() !== 'POST')
              return retryable
            // The single request failed: retry this file as POST then PATCH, which can resume.
            upload.options.uploadDataDuringCreation = false
            if (retryable || status === 429)
              return retryable
            // A server or proxy may refuse bytes in the create: stop sending them for the next files
            // too. If the refusal had another reason, the plain create gets it again and fails.
            sendBytesInCreate = false
            return true
          },
          removeFingerprintOnSuccess: true,
          metadata: {
            filename,
            filetype,
          },
          headers: uploadHeaders,
          onAfterResponse(_request, response) {
            const abandonError = parseManifestUploadAbandonBody(response.getBody())
            if (abandonError)
              return abandonController.abandon(abandonError)
          },
          onError: (error) => {
            const abandonError = getManifestUploadAbandonError(error)
            if (abandonError) {
              void abandonController.abandon(abandonError)
              return
            }

            abandonController.unregister(upload)
            const errorMessage = options.verbose ? formatVerboseError(error) : error.toString()

            // Turn the backend's `app_not_found` rejection into the actionable `app add`
            // hint. Without this the raw tus error object escapes as an unhandled
            // rejection instead of a clear user error.
            if (isAppNotFoundError(error)) {
              log.error(`Failed to upload ${filePathUnix}: ${errorMessage}`)
              reject(new Error(appAddHintMessage(appId)))
              return
            }

            // Try to extract requestId from error message
            let requestId: string | undefined
            try {
              // TUS errors often include response text in the format: "response text: {json}"
              const responseTextMatch = errorMessage.match(/response text: (\{.*?\})/)
              if (responseTextMatch && responseTextMatch[1]) {
                const errorResponse = JSON.parse(responseTextMatch[1])
                requestId = errorResponse.moreInfo?.requestId
              }
            }
            catch {
              // Ignore JSON parse errors
            }

            const requestIdSuffix = requestId ? ` [requestId: ${requestId}]` : ''
            log.error(`Failed to upload ${filePathUnix}: ${errorMessage}${requestIdSuffix}`)

            reject(error)
          },
          onProgress() {
            const percentage = ((uploadedFiles / totalFiles) * 100).toFixed(2)
            spinner.message(`Uploading delta update: ${percentage}%`)
          },
          onSuccess({ lastResponse }) {
            abandonController.unregister(upload)
            uploadedFiles++
            resolve({
              file_name: uploadPathUnix,
              s3_path: filename,
              file_hash: file.hash,
              file_size_receipt: lastResponse.getHeader('X-Capgo-Manifest-Size-Receipt') ?? undefined,
            })
          },
        })

        if (abandonController.register(upload, reject))
          upload.start()
      })
    }

    // Sliding pool: a free slot starts the next file at once, so one slow upload
    // never stalls a whole batch. The cap still bounds load on the server.
    const concurrency = options.deltaUploadConcurrency ?? 50
    const results: any[] = await runWorkerPool(manifest.length, concurrency, async (index) => {
      abandonController.throwIfAbandoned()
      const result = await uploadFile(manifest[index]!, index)
      if (totalFiles > 1)
        spinner.message(`Processed ${uploadedFiles}/${totalFiles} delta files`)
      return result
    })
    if (results.some(entry => !entry.file_size_receipt))
      throw new CliUserError('Manifest upload did not return a size receipt for every file')
    const endTime = performance.now()
    const uploadTime = ((endTime - startTime) / 1000).toFixed(2)
    spinner.stop(`Delta update uploaded successfully 💪 in (${uploadTime} seconds)`)

    if (brFilesCount > 0) {
      log.info(`${brFilesCount} of ${totalFiles} files were compressed with brotli and use .br extension`)
    }

    if (telemetry) {
      telemetry.deltaFiles = totalFiles
      telemetry.deltaBrotliFiles = brFilesCount
      telemetry.deltaUploadSeconds = Number(uploadTime)
    }
    return results
  }
  catch (error) {
    const endTime = performance.now()
    const uploadTime = ((endTime - startTime) / 1000).toFixed(2)
    spinner.error(`Failed to upload delta update (after ${uploadTime} seconds)`)

    if (error instanceof ManifestUploadAbandonError)
      throw error

    const errorMessage = options.verbose ? formatVerboseError(error) : String(error)
    if (userRequestedDelta) {
      // User explicitly requested delta/partial updates, so we should fail
      log.error(`Error uploading delta update: ${errorMessage}`)
      log.error(`Delta upload was explicitly requested but failed. Upload aborted.`)
      throw error
    }
    else {
      // Delta was auto-enabled, treat as non-critical
      log.info(`Error uploading delta update: ${errorMessage}, This is not a critical error, the bundle has been uploaded without the delta files`)
      return null
    }
  }
}
