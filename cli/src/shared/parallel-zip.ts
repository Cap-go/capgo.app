import { Buffer } from 'node:buffer'
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { platform as osPlatform } from 'node:os'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'
import { defaultCpuConcurrency, runWorkerPool } from './worker-pool'

const deflateRawAsync = promisify(zlib.deflateRaw)

const EMPTY_BUFFER = Buffer.alloc(0)

// ZIP format signatures and constants (PKWARE APPNOTE 6.3.x)
const LOCAL_FILE_HEADER_SIG = 0x04034B50
const CENTRAL_DIR_HEADER_SIG = 0x02014B50
const EOCD_SIG = 0x06054B50
const ZIP64_EOCD_SIG = 0x06064B50
const ZIP64_LOCATOR_SIG = 0x07064B50
const ZIP64_EXTRA_HEADER_ID = 0x0001

const LOCAL_FILE_HEADER_SIZE = 30
const CENTRAL_DIR_HEADER_SIZE = 46
const EOCD_SIZE = 22
const ZIP64_EOCD_SIZE = 56
const ZIP64_LOCATOR_SIZE = 20

const ZIP_METHOD_STORED = 0
const ZIP_METHOD_DEFLATED = 8
const ZIP_FLAG_UTF8 = 0x0800
const ZIP_VERSION_STORED = 10
const ZIP_VERSION_DEFLATED = 20
const ZIP_VERSION_ZIP64 = 45

const UINT16_MAX = 0xFFFF
const UINT32_MAX = 0xFFFFFFFF

const MIN_VIDEO_PROBE_SIZE = 4 * 1024 * 1024
// Bound both the amount of video we speculate on per archive and the
// sampling work per file. Larger bundles keep the original DEFLATE path.
const MAX_VIDEO_STORE_ARCHIVE_SIZE = 64 * 1024 * 1024

const DEFAULT_MADE_BY = (osPlatform() === 'win32' ? 0x0A00 : 0x0300) | 20

/** Extensions whose payloads are already compressed and waste CPU under DEFLATE. */
const PRECOMPRESSED_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
  '.woff2',
  '.mp4',
  '.mov',
  '.webm',
  '.mp3',
  '.aac',
  '.ogg',
  '.m4a',
  '.flac',
  '.zip',
  '.jar',
  '.aar',
  '.gz',
  '.br',
  '.7z',
])

function isPrecompressedZipExtension(entryName: string): boolean {
  const ext = posix.extname(entryName).toLowerCase()
  return ext.length > 0 && PRECOMPRESSED_EXTENSIONS.has(ext)
}

function isProbedWebVideo(entryName: string): boolean {
  return /\.(?:mp4|webm)$/i.test(entryName)
}

const nativeCrc32: ((data: Uint8Array) => number) | undefined = (
  zlib as typeof zlib & { crc32?: (data: Uint8Array) => number }
).crc32

let fallbackCrcTable: Uint32Array | undefined

function getFallbackCrcTable(): Uint32Array {
  if (!fallbackCrcTable) {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let j = 0; j < 8; j++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
      }
      table[i] = c >>> 0
    }
    fallbackCrcTable = table
  }
  return fallbackCrcTable
}

/** Compute unsigned IEEE 802.3 CRC32 using native `zlib.crc32` when available, with a JS table fallback. */
export function computeCrc32(data: Uint8Array): number {
  if (data.length === 0)
    return 0
  if (typeof nativeCrc32 === 'function')
    return nativeCrc32(data) >>> 0
  const table = getFallbackCrcTable()
  let crc = 0xFFFFFFFF
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]!) & 0xFF]! ^ (crc >>> 8)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function toDosDateTime(date: Date): number {
  const year = date.getFullYear()
  if (year < 1980)
    return 0
  const dosDate = (((year - 1980) & 0x7F) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  return ((dosDate << 16) | dosTime) >>> 0
}

function writeUInt64LE(view: DataView, value: number, offset: number): void {
  const lo = value >>> 0
  const hi = Math.floor(value / 0x100000000) >>> 0
  view.setUint32(offset, lo, true)
  view.setUint32(offset + 4, hi, true)
}

function normalizeZipEntryName(rawName: string, isDirectory: boolean): string {
  const unixPath = rawName.replace(/\\/g, '/')
  const normalized = posix.normalize(`/${unixPath}`).replace(/^\/+/, '').replace(/\/+$/, '')
  if (!normalized || normalized === '.')
    return ''
  return isDirectory ? `${normalized}/` : normalized
}

export interface ParallelZipEntryInput {
  /** Path inside the archive (normalized to POSIX forward slashes). */
  name: string
  /** In-memory uncompressed data (ignored for directories; optional when `localPath` is set). */
  data?: Buffer
  /** Optional local filesystem path read asynchronously during parallel compression. */
  localPath?: string
  /** Whether this entry is a directory. */
  isDirectory?: boolean
  /** Store uncompressed (method 0), or probe large videos in web bundles. Defaults to true for pre-compressed media/archive extensions, false otherwise. */
  store?: boolean | 'probe-video'
  /** Modification timestamp (defaults to current time). */
  mtime?: Date
  /** Explicit ZIP `version made by` (defaults to UNIX 2.0 on macOS/Linux, NTFS 2.0 on Windows). */
  madeBy?: number
  /** Explicit 32-bit external file attributes (overrides `unixMode`). */
  externalAttr?: number
  /** Unix permission/type mode (e.g. `stats.mode`). */
  unixMode?: number
}

export interface ParallelZipOptions {
  /** Max concurrent file reads + deflateRaw operations (default: CPU core count up to 16). */
  concurrency?: number
  /** Sort entries lexicographically by normalized POSIX name before writing (default: true). */
  sort?: boolean
  /** Fall back to DEFLATE if storing videos would exceed this ZIP size. */
  videoStoreLimit?: number
}

interface PreparedZipEntry {
  name: string
  nameBuf: Buffer
  compressedData: Buffer
  uncompressedSize: number
  compressedSize: number
  crc: number
  method: number
  dosTime: number
  madeBy: number
  externalAttr: number
}

function computeExternalAttr(entry: ParallelZipEntryInput, isDirectory: boolean): number {
  if (entry.externalAttr !== undefined)
    return entry.externalAttr >>> 0
  const dosAttr = isDirectory ? 0x10 : 0
  const fileType = isDirectory ? 0o040000 : 0o100000
  const perms = entry.unixMode !== undefined
    ? (entry.unixMode & 0o7777)
    : (isDirectory ? 0o755 : 0o644)
  const unixAttr = (fileType | perms) & 0xFFFF
  return (dosAttr | (unixAttr << 16)) >>> 0
}

// Check the whole interior for repetition between DEFLATE samples. Keep
// one three-byte pattern per slot (32 KiB total). Ignore the low bit of each
// byte so small changes such as incrementing counters don't hide repetition.
function hasRepeatedVideoData(data: Buffer, edgeSize: number): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const slotBits = 13
  const seen = new Uint32Array(1 << slotBits).fill(0xFFFFFFFF)
  const blockSize = 3 * 32 * 1024
  const end = data.length - edgeSize
  let repeats = 0
  for (let start = edgeSize; start < end; start += blockSize) {
    const limit = Math.min(start + blockSize, end)
    for (let i = start; i + 3 <= limit; i += 3) {
      // Use a discarded bit to choose the first or last three bytes. A
      // single copy at a distance not divisible by three can then match.
      // The trailing metadata edge leaves room for the fourth byte.
      const word = view.getUint32(i, true)
      const shift = (word & 1) * 8
      const triple = (word >>> shift) & 0xFEFEFE
      // Multiplicative hashing spreads triples with common prefixes.
      const slot = Math.imul(triple, 0x9E3779B1) >>> (32 - slotBits)
      if (seen[slot] === triple && ++repeats >= 384)
        return true
      seen[slot] = triple
    }
    // Random data averages 128 matches per full block (32K × 2^13 / 2^21).
    // Allow 25% headroom for noise and carry excess matches forward so
    // sparse copies across consecutive blocks also trigger compression.
    repeats = Math.max(0, repeats - 160)
  }
  return false
}

// Only the web folder walker opts in. Native build archives and delta packs
// keep their existing compression choices, even for the same file names.
async function shouldStoreVideo(name: string, data: Buffer): Promise<boolean> {
  if (data.length < MIN_VIDEO_PROBE_SIZE || data.length > MAX_VIDEO_STORE_ARCHIVE_SIZE)
    return false
  const isMp4 = /\.mp4$/i.test(name) && data.toString('latin1', 4, 8) === 'ftyp'
  const isWebm = /\.webm$/i.test(name) && data.readUInt32BE(0) === 0x1A45DFA3
  if (!isMp4 && !isWebm)
    return false

  // Padding can sit entirely between samples. Every 4 KiB run of a single
  // byte contains an aligned pair of identical 1 KiB blocks. Compare the
  // first words before creating views so ordinary video stays cheap.
  const block = 1024
  for (let start = 0; start + 2 * block <= data.length; start += 2 * block) {
    const mid = start + block
    if (data.readUInt32LE(start) === data.readUInt32LE(mid)
      && data.subarray(start, mid).equals(data.subarray(mid, mid + block)))
      return false
  }

  const edgeSize = 32 * 1024
  if (hasRepeatedVideoData(data, edgeSize))
    return false

  // Container metadata near either end often compresses well.
  // Keep DEFLATE if those savings alone exceed 8 KiB or 0.1% of the file.
  const edges = Buffer.concat([data.subarray(0, edgeSize), data.subarray(-edgeSize)])
  const edgeSavings = edges.length - (await deflateRawAsync(edges)).length
  if (edgeSavings > Math.min(8192, data.length / 1000))
    return false

  // Wide windows catch local repetition. Vary the narrow slice position
  // deterministically to avoid always sampling the same periodic metadata.
  const windowSize = 8 * 1024
  const windowCount = 15
  const starts = Array.from({ length: windowCount }, (_, i) => Math.floor((data.length - windowSize) * (i + 1) / (windowCount + 1)))
  const windows = starts.map(start => data.subarray(start, start + windowSize))
  const sliceSize = 256
  const stride = 32 * 1024 + sliceSize
  for (let start = edgeSize; start + stride <= data.length - edgeSize; start += stride) {
    const offset = start + data.readUInt16LE(start) % (stride - sliceSize)
    // Overlapping samples would introduce artificial repetition.
    if (!starts.some(wide => offset < wide + windowSize && offset + sliceSize > wide))
      windows.push(data.subarray(offset, offset + sliceSize))
  }

  const sample = Buffer.concat(windows)
  return (await deflateRawAsync(sample)).length >= sample.length
}

/**
 * Build a spec-compliant ZIP archive buffer using parallel async `zlib.deflateRaw`
 * and native `zlib.crc32` (with JS fallback). Compatible with `AdmZip`, `unzip`,
 * `java.util.zip.ZipInputStream`, and `SSZipArchive`.
 */
export async function buildZipBufferParallel(
  rawEntries: readonly ParallelZipEntryInput[],
  options: ParallelZipOptions = {},
): Promise<Buffer> {
  const defaultMtime = new Date()
  const normalizedInputs: Array<{ entry: ParallelZipEntryInput, name: string, isDirectory: boolean }> = []
  for (const entry of rawEntries) {
    const isDirectory = Boolean(entry.isDirectory) || entry.name.endsWith('/')
    const name = normalizeZipEntryName(entry.name, isDirectory)
    if (!name)
      continue
    normalizedInputs.push({ entry, name, isDirectory })
  }

  if (options.sort !== false && normalizedInputs.length > 1) {
    normalizedInputs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  const concurrency = options.concurrency ?? defaultCpuConcurrency()
  const prepared = await runWorkerPool<PreparedZipEntry>(normalizedInputs.length, concurrency, async (index) => {
    const { entry, name, isDirectory } = normalizedInputs[index]!
    const nameBuf = Buffer.from(name, 'utf-8')
    const dosTime = toDosDateTime(entry.mtime ?? defaultMtime)
    const madeBy = entry.madeBy ?? DEFAULT_MADE_BY
    const externalAttr = computeExternalAttr(entry, isDirectory)

    if (isDirectory) {
      return {
        name,
        nameBuf,
        compressedData: EMPTY_BUFFER,
        uncompressedSize: 0,
        compressedSize: 0,
        crc: 0,
        method: ZIP_METHOD_STORED,
        dosTime,
        madeBy,
        externalAttr,
      }
    }

    const rawData = entry.data !== undefined
      ? entry.data
      : entry.localPath
        ? await readFile(entry.localPath)
        : EMPTY_BUFFER

    const uncompressedSize = rawData.length
    if (uncompressedSize === 0) {
      return {
        name,
        nameBuf,
        compressedData: EMPTY_BUFFER,
        uncompressedSize: 0,
        compressedSize: 0,
        crc: 0,
        method: ZIP_METHOD_STORED,
        dosTime,
        madeBy,
        externalAttr,
      }
    }

    const crc = computeCrc32(rawData)
    const shouldStore = entry.store === true
      || (entry.store === 'probe-video' && await shouldStoreVideo(name, rawData))
      || (entry.store === undefined && isPrecompressedZipExtension(name) && !isProbedWebVideo(name))
    if (shouldStore) {
      return {
        name,
        nameBuf,
        compressedData: rawData,
        uncompressedSize,
        compressedSize: uncompressedSize,
        crc,
        method: ZIP_METHOD_STORED,
        dosTime,
        madeBy,
        externalAttr,
      }
    }

    const compressedData = await deflateRawAsync(rawData)
    return {
      name,
      nameBuf,
      compressedData,
      uncompressedSize,
      compressedSize: compressedData.length,
      crc,
      method: ZIP_METHOD_DEFLATED,
      dosTime,
      madeBy,
      externalAttr,
    }
  })

  const storedVideos = prepared.filter((item, index) =>
    item.method === ZIP_METHOD_STORED && normalizedInputs[index]!.entry.store === 'probe-video' && item.uncompressedSize > 0)
  const limit = Math.min(options.videoStoreLimit ?? Infinity, MAX_VIDEO_STORE_ARCHIVE_SIZE)
  return assembleZip(prepared, storedVideos, limit, concurrency)
}

async function assembleZip(prepared: PreparedZipEntry[], storedVideos: PreparedZipEntry[], limit: number, concurrency: number): Promise<Buffer> {
  // Pass 1: compute exact offsets and total output size so we allocate once.
  const localOffsets = new Array<number>(prepared.length)
  const localExtraSizes = new Array<number>(prepared.length)
  const centralExtraSizes = new Array<number>(prepared.length)
  let offset = 0
  let centralDirSize = 0

  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!
    localOffsets[i] = offset

    const needsZip64Size = item.compressedSize >= UINT32_MAX || item.uncompressedSize >= UINT32_MAX
    const needsZip64Offset = offset >= UINT32_MAX
    const localExtraSize = needsZip64Size ? 20 : 0
    const centralExtraPayload = (needsZip64Size ? 16 : 0) + (needsZip64Offset ? 8 : 0)
    const centralExtraSize = centralExtraPayload > 0 ? 4 + centralExtraPayload : 0

    localExtraSizes[i] = localExtraSize
    centralExtraSizes[i] = centralExtraSize

    offset += LOCAL_FILE_HEADER_SIZE + item.nameBuf.length + localExtraSize + item.compressedSize
    centralDirSize += CENTRAL_DIR_HEADER_SIZE + item.nameBuf.length + centralExtraSize
  }

  const centralDirOffset = offset
  const entryCount = prepared.length
  const needsZip64Eocd = entryCount >= UINT16_MAX
    || centralDirSize >= UINT32_MAX
    || centralDirOffset >= UINT32_MAX

  const totalSize = centralDirOffset
    + centralDirSize
    + (needsZip64Eocd ? ZIP64_EOCD_SIZE + ZIP64_LOCATOR_SIZE : 0)
    + EOCD_SIZE

  // Use the exact size including paths, directories and ZIP64 headers.
  // Reuse the bytes already read and recompute offsets once before allocation.
  if (storedVideos.length && totalSize > limit) {
    await runWorkerPool(storedVideos.length, concurrency, async (index) => {
      const item = storedVideos[index]!
      item.compressedData = await deflateRawAsync(item.compressedData)
      item.compressedSize = item.compressedData.length
      item.method = ZIP_METHOD_DEFLATED
    })
    return assembleZip(prepared, [], limit, concurrency)
  }

  const out = Buffer.allocUnsafe(totalSize)
  const outView = new DataView(out.buffer, out.byteOffset, out.byteLength)
  let pos = 0

  // Pass 2: write local file headers + compressed payloads.
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!
    const localExtraSize = localExtraSizes[i]!
    const needsZip64Size = localExtraSize > 0
    const versionNeeded = needsZip64Size
      ? ZIP_VERSION_ZIP64
      : item.method === ZIP_METHOD_DEFLATED ? ZIP_VERSION_DEFLATED : ZIP_VERSION_STORED

    out.writeUInt32LE(LOCAL_FILE_HEADER_SIG, pos)
    out.writeUInt16LE(versionNeeded, pos + 4)
    out.writeUInt16LE(ZIP_FLAG_UTF8, pos + 6)
    out.writeUInt16LE(item.method, pos + 8)
    out.writeUInt32LE(item.dosTime, pos + 10)
    out.writeUInt32LE(item.crc, pos + 14)
    out.writeUInt32LE(needsZip64Size ? UINT32_MAX : item.compressedSize, pos + 18)
    out.writeUInt32LE(needsZip64Size ? UINT32_MAX : item.uncompressedSize, pos + 22)
    out.writeUInt16LE(item.nameBuf.length, pos + 26)
    out.writeUInt16LE(localExtraSize, pos + 28)
    pos += LOCAL_FILE_HEADER_SIZE

    out.set(item.nameBuf, pos)
    pos += item.nameBuf.length

    if (needsZip64Size) {
      out.writeUInt16LE(ZIP64_EXTRA_HEADER_ID, pos)
      out.writeUInt16LE(16, pos + 2)
      writeUInt64LE(outView, item.uncompressedSize, pos + 4)
      writeUInt64LE(outView, item.compressedSize, pos + 12)
      pos += 20
    }

    if (item.compressedSize > 0) {
      out.set(item.compressedData, pos)
      pos += item.compressedSize
    }
  }

  // Pass 3: write central directory file headers.
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i]!
    const localOffset = localOffsets[i]!
    const centralExtraSize = centralExtraSizes[i]!
    const needsZip64Size = item.compressedSize >= UINT32_MAX || item.uncompressedSize >= UINT32_MAX
    const needsZip64Offset = localOffset >= UINT32_MAX
    const versionNeeded = (needsZip64Size || needsZip64Offset)
      ? ZIP_VERSION_ZIP64
      : item.method === ZIP_METHOD_DEFLATED ? ZIP_VERSION_DEFLATED : ZIP_VERSION_STORED

    out.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, pos)
    out.writeUInt16LE(item.madeBy, pos + 4)
    out.writeUInt16LE(versionNeeded, pos + 6)
    out.writeUInt16LE(ZIP_FLAG_UTF8, pos + 8)
    out.writeUInt16LE(item.method, pos + 10)
    out.writeUInt32LE(item.dosTime, pos + 12)
    out.writeUInt32LE(item.crc, pos + 16)
    out.writeUInt32LE(needsZip64Size ? UINT32_MAX : item.compressedSize, pos + 20)
    out.writeUInt32LE(needsZip64Size ? UINT32_MAX : item.uncompressedSize, pos + 24)
    out.writeUInt16LE(item.nameBuf.length, pos + 28)
    out.writeUInt16LE(centralExtraSize, pos + 30)
    out.writeUInt16LE(0, pos + 32) // comment length
    out.writeUInt16LE(0, pos + 34) // disk number start
    out.writeUInt16LE(0, pos + 36) // internal file attributes
    out.writeUInt32LE(item.externalAttr, pos + 38)
    out.writeUInt32LE(needsZip64Offset ? UINT32_MAX : localOffset, pos + 42)
    pos += CENTRAL_DIR_HEADER_SIZE

    out.set(item.nameBuf, pos)
    pos += item.nameBuf.length

    if (centralExtraSize > 0) {
      out.writeUInt16LE(ZIP64_EXTRA_HEADER_ID, pos)
      out.writeUInt16LE(centralExtraSize - 4, pos + 2)
      let extraPos = pos + 4
      if (needsZip64Size) {
        writeUInt64LE(outView, item.uncompressedSize, extraPos)
        extraPos += 8
        writeUInt64LE(outView, item.compressedSize, extraPos)
        extraPos += 8
      }
      if (needsZip64Offset) {
        writeUInt64LE(outView, localOffset, extraPos)
      }
      pos += centralExtraSize
    }
  }

  // Pass 4: write ZIP64 EOCD + locator (if needed) and standard EOCD.
  if (needsZip64Eocd) {
    const zip64EocdOffset = pos
    out.writeUInt32LE(ZIP64_EOCD_SIG, pos)
    writeUInt64LE(outView, ZIP64_EOCD_SIZE - 12, pos + 4)
    out.writeUInt16LE(ZIP_VERSION_ZIP64, pos + 12)
    out.writeUInt16LE(ZIP_VERSION_ZIP64, pos + 14)
    out.writeUInt32LE(0, pos + 16) // number of this disk
    out.writeUInt32LE(0, pos + 20) // disk where central directory starts
    writeUInt64LE(outView, entryCount, pos + 24)
    writeUInt64LE(outView, entryCount, pos + 32)
    writeUInt64LE(outView, centralDirSize, pos + 40)
    writeUInt64LE(outView, centralDirOffset, pos + 48)
    pos += ZIP64_EOCD_SIZE

    out.writeUInt32LE(ZIP64_LOCATOR_SIG, pos)
    out.writeUInt32LE(0, pos + 4) // disk with start of zip64 EOCD
    writeUInt64LE(outView, zip64EocdOffset, pos + 8)
    out.writeUInt32LE(1, pos + 16) // total number of disks
    pos += ZIP64_LOCATOR_SIZE
  }

  out.writeUInt32LE(EOCD_SIG, pos)
  out.writeUInt16LE(0, pos + 4) // disk number
  out.writeUInt16LE(0, pos + 6) // disk with central directory
  out.writeUInt16LE(Math.min(entryCount, UINT16_MAX), pos + 8)
  out.writeUInt16LE(Math.min(entryCount, UINT16_MAX), pos + 10)
  out.writeUInt32LE(Math.min(centralDirSize, UINT32_MAX), pos + 12)
  out.writeUInt32LE(Math.min(centralDirOffset, UINT32_MAX), pos + 16)
  out.writeUInt16LE(0, pos + 20) // archive comment length

  return out
}

/**
 * Walk a local directory recursively (guarding against symlink cycles via `realpathSync`)
 * and build a POSIX-path ZIP buffer using parallel async deflate + native CRC32.
 */
export async function zipFolderParallel(
  folderPath: string,
  options: ParallelZipOptions = {},
): Promise<Buffer> {
  const rootRealPath = realpathSync(folderPath)
  const activeDirs = new Set<string>([rootRealPath])
  const entries: ParallelZipEntryInput[] = []

  const walk = (dirPath: string, relPrefix: string, currentRealDir: string) => {
    const items = readdirSync(dirPath, { withFileTypes: true })
    for (const dirent of items) {
      const item = dirent.name
      const fullPath = join(dirPath, item)
      const relZipPath = relPrefix ? `${relPrefix}/${item}` : item

      let isSymlink = dirent.isSymbolicLink()
      let isDirectory = dirent.isDirectory()
      let isFile = dirent.isFile()

      if (!isSymlink && !isDirectory && !isFile) {
        const lstats = lstatSync(fullPath)
        isSymlink = lstats.isSymbolicLink()
        isDirectory = lstats.isDirectory()
        isFile = lstats.isFile()
      }

      if (isSymlink) {
        const stats = statSync(fullPath)
        if (stats.isDirectory()) {
          entries.push({
            name: `${relZipPath}/`,
            isDirectory: true,
            mtime: stats.mtime,
            unixMode: stats.mode,
          })
          const realDir = realpathSync(fullPath)
          if (!activeDirs.has(realDir)) {
            activeDirs.add(realDir)
            try {
              walk(fullPath, relZipPath, realDir)
            }
            finally {
              activeDirs.delete(realDir)
            }
          }
        }
        else if (stats.isFile()) {
          entries.push({
            name: relZipPath,
            localPath: fullPath,
            isDirectory: false,
            store: isProbedWebVideo(relZipPath)
              ? (stats.size >= MIN_VIDEO_PROBE_SIZE ? 'probe-video' : false)
              : undefined,
            mtime: stats.mtime,
            unixMode: stats.mode,
          })
        }
      }
      else if (isDirectory) {
        const stats = statSync(fullPath)
        entries.push({
          name: `${relZipPath}/`,
          isDirectory: true,
          mtime: stats.mtime,
          unixMode: stats.mode,
        })
        const realDir = join(currentRealDir, item)
        if (!activeDirs.has(realDir)) {
          activeDirs.add(realDir)
          try {
            walk(fullPath, relZipPath, realDir)
          }
          finally {
            activeDirs.delete(realDir)
          }
        }
      }
      else if (isFile) {
        const stats = statSync(fullPath)
        entries.push({
          name: relZipPath,
          localPath: fullPath,
          isDirectory: false,
          store: isProbedWebVideo(relZipPath)
            ? (stats.size >= MIN_VIDEO_PROBE_SIZE ? 'probe-video' : false)
            : undefined,
          mtime: stats.mtime,
          unixMode: stats.mode,
        })
      }
    }
  }

  walk(folderPath, '', rootRealPath)
  return buildZipBufferParallel(entries, options)
}
