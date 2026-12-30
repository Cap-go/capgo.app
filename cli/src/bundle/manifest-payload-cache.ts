import type { FileHandle } from 'node:fs/promises'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, unlinkSync } from 'node:fs'
import { open, readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface CachedManifestPayload {
  fileName: string
  compression: 'none' | 'brotli'
  uploadedBytesSha256: string
  uploadedBytesSize: number
}

export interface ManifestPayloadCacheOptions {
  /** Maximum buffered pack bytes before flushing to disk. Defaults to 4 MB. */
  flushThresholdBytes?: number
}

/** Flush buffered pack writes once they reach 4 MB so peak RAM stays bounded on large bundles. */
export const DEFAULT_PACK_FLUSH_THRESHOLD_BYTES = 4 * 1024 * 1024

const MAX_PACK_CREATE_ATTEMPTS = 5

/**
 * Detaches views backed by an oversized ArrayBuffer (such as Node's zlib/Brotli
 * output slices or shared Buffer pool slabs) into an unpooled exact-sized Buffer
 * so `pendingChunks` never retains hundreds of MB while buffered below the flush
 * threshold. Uses `Buffer.allocUnsafeSlow` rather than `Buffer.from`, which still
 * allocates from the shared Buffer pool.
 */
function detachOversizedBackingBuffer(bytes: Buffer): Buffer {
  const length = bytes.byteLength
  if (bytes.buffer.byteLength <= length * 2)
    return bytes
  const owned = Buffer.allocUnsafeSlow(length)
  bytes.copy(owned)
  return owned
}

type CachedEntryLocation
  = | { kind: 'empty' }
    | { kind: 'source', sourcePath: string }
    | { kind: 'pack', offset: number, length: number }

interface StoredEntry {
  payload: CachedManifestPayload
  location: CachedEntryLocation
}

async function writeBufferAt(fh: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let written = 0
  while (written < buffer.byteLength) {
    const { bytesWritten } = await fh.write(buffer, written, buffer.byteLength - written, position + written)
    if (bytesWritten <= 0)
      throw new Error('Short write to manifest payload pack file')
    written += bytesWritten
  }
}

async function writeChunksAt(
  fh: FileHandle,
  chunks: Buffer[],
  totalBytes: number,
  position: number,
  flushThresholdBytes: number,
): Promise<void> {
  if (chunks.length === 1) {
    await writeBufferAt(fh, chunks[0]!, position)
    return
  }
  // Avoid copying multi-megabyte single chunks into a giant concat buffer.
  if (totalBytes <= flushThresholdBytes * 2) {
    await writeBufferAt(fh, Buffer.concat(chunks, totalBytes), position)
    return
  }
  let cursor = position
  let smallBatch: Buffer[] = []
  let smallBytes = 0
  const flushSmallBatch = async () => {
    if (smallBatch.length === 0)
      return
    const out = smallBatch.length === 1 ? smallBatch[0]! : Buffer.concat(smallBatch, smallBytes)
    smallBatch = []
    smallBytes = 0
    await writeBufferAt(fh, out, cursor)
    cursor += out.byteLength
  }
  for (const chunk of chunks) {
    if (chunk.byteLength >= flushThresholdBytes) {
      await flushSmallBatch()
      await writeBufferAt(fh, chunk, cursor)
      cursor += chunk.byteLength
      continue
    }
    smallBatch.push(chunk)
    smallBytes += chunk.byteLength
    if (smallBytes >= flushThresholdBytes)
      await flushSmallBatch()
  }
  await flushSmallBatch()
}

async function readBufferAt(fh: FileHandle, length: number, position: number): Promise<Buffer | undefined> {
  const buffer = Buffer.allocUnsafe(length)
  let totalRead = 0
  while (totalRead < length) {
    const { bytesRead } = await fh.read(buffer, totalRead, length - totalRead, position + totalRead)
    if (bytesRead <= 0)
      return undefined
    totalRead += bytesRead
  }
  return buffer
}

/**
 * Keeps the exact bytes prepared for each delta entry (compressed, encrypted)
 * between `prepareManifestUploadEntries` and `uploadPartial`, so the upload
 * step does not compress and encrypt every file a second time and a
 * 10,000-file bundle is never held in memory at once.
 *
 * Transformed entries are appended to a single buffered pack file (eliminating
 * thousands of per-entry temp files and recursive `rm -rf`), while
 * untransformed unencrypted entries reference their original `sourcePath`
 * directly with zero temp disk I/O and byte-exact SHA-256 verification on read.
 */
export class ManifestPayloadCache {
  private readonly entries = new Map<number, StoredEntry>()
  private readonly flushThresholdBytes: number
  private fileHandle: FileHandle | null = null
  private packPath: string | undefined
  private packCreated = false
  private pendingChunks: Buffer[] = []
  private pendingBytes = 0
  private logicalOffset = 0
  private writtenOffset = 0
  private writeQueue: Promise<void> = Promise.resolve()
  private writeFailed = false
  private activeReads = 0
  private resolveReadsDrained: (() => void) | null = null
  private disposed = false
  private disposePromise: Promise<void> | null = null
  private readonly onExit = () => this.disposeSync()

  private constructor(options?: ManifestPayloadCacheOptions) {
    const threshold = options?.flushThresholdBytes ?? DEFAULT_PACK_FLUSH_THRESHOLD_BYTES
    this.flushThresholdBytes = Number.isFinite(threshold) && threshold > 0
      ? Math.floor(threshold)
      : DEFAULT_PACK_FLUSH_THRESHOLD_BYTES
    process.once('exit', this.onExit)
  }

  static async create(options?: ManifestPayloadCacheOptions): Promise<ManifestPayloadCache> {
    return new ManifestPayloadCache(options)
  }

  /** Number of cached manifest entries (pack, zero-copy source, and empty). */
  get size(): number {
    return this.entries.size
  }

  /** Path of the single temp pack file once created, or undefined when no transformed bytes were spilled. */
  get packFilePath(): string | undefined {
    return this.packCreated ? this.packPath : undefined
  }

  private async ensureOpen(): Promise<FileHandle> {
    if (this.fileHandle)
      return this.fileHandle
    for (let attempt = 0; attempt < MAX_PACK_CREATE_ATTEMPTS; attempt++) {
      const candidate = join(tmpdir(), `capgo-delta-${process.pid}-${randomBytes(8).toString('hex')}.pack`)
      try {
        const fh = await open(candidate, 'wx+', 0o600)
        this.packPath = candidate
        this.packCreated = true
        this.fileHandle = fh
        return fh
      }
      catch (error: any) {
        if (error?.code === 'EEXIST')
          continue
        throw error
      }
    }
    throw new Error('Could not create a unique manifest payload pack file')
  }

  /**
   * Records an untransformed, unencrypted entry by referencing its original
   * file on disk directly (zero-copy, zero temp writes). `dispose()` never
   * deletes `sourcePath`.
   */
  setSource(id: number, payload: CachedManifestPayload, sourcePath: string): void {
    if (this.disposed)
      return
    this.entries.set(id, {
      payload,
      location: { kind: 'source', sourcePath },
    })
  }

  async set(id: number, payload: CachedManifestPayload, bytes: Buffer): Promise<void> {
    if (this.disposed || this.writeFailed)
      return
    if (bytes.byteLength === 0) {
      this.entries.set(id, { payload, location: { kind: 'empty' } })
      return
    }
    const offset = this.logicalOffset
    const length = bytes.byteLength
    this.logicalOffset += length
    this.pendingChunks.push(detachOversizedBackingBuffer(bytes))
    this.pendingBytes += length
    this.entries.set(id, {
      payload,
      location: { kind: 'pack', offset, length },
    })
    if (this.pendingBytes >= this.flushThresholdBytes)
      await this.flush()
  }

  /** Flushes any buffered pack writes to disk so positional reads can observe them. */
  async flush(): Promise<void> {
    if (this.disposed)
      return
    if (this.pendingBytes > 0) {
      const chunks = this.pendingChunks
      const byteLength = this.pendingBytes
      const batchStartOffset = this.logicalOffset - byteLength
      this.pendingChunks = []
      this.pendingBytes = 0
      const task = this.writeQueue.then(async () => {
        if (this.disposed || this.writeFailed)
          return
        try {
          const fh = await this.ensureOpen()
          if (this.disposed)
            return
          await writeChunksAt(fh, chunks, byteLength, batchStartOffset, this.flushThresholdBytes)
          if (batchStartOffset === this.writtenOffset)
            this.writtenOffset = batchStartOffset + byteLength
        }
        catch (error) {
          this.writeFailed = true
          throw error
        }
      })
      this.writeQueue = task.catch(() => undefined)
      await task
      return
    }
    await this.writeQueue
  }

  get(id: number): CachedManifestPayload | undefined {
    return this.entries.get(id)?.payload
  }

  /** The cached bytes, or undefined when this entry was never cached, changed on disk, or the cache was disposed. */
  async read(id: number): Promise<Buffer | undefined> {
    const entry = this.entries.get(id)
    if (!entry || this.disposed)
      return undefined

    if (entry.location.kind === 'empty')
      return entry.payload.uploadedBytesSize === 0 ? Buffer.alloc(0) : undefined

    if (entry.location.kind === 'source') {
      try {
        const bytes = await readFile(entry.location.sourcePath)
        if (this.disposed)
          return undefined
        if (bytes.byteLength !== entry.payload.uploadedBytesSize)
          return undefined
        if (createHash('sha256').update(bytes).digest('hex') !== entry.payload.uploadedBytesSha256)
          return undefined
        return bytes
      }
      catch {
        return undefined
      }
    }

    const { offset, length } = entry.location
    if (length !== entry.payload.uploadedBytesSize)
      return undefined

    try {
      if (this.pendingBytes > 0 || offset + length > this.writtenOffset)
        await this.flush()
    }
    catch {
      return undefined
    }

    if (this.disposed || !this.fileHandle || offset + length > this.writtenOffset)
      return undefined

    const fh = this.fileHandle
    this.activeReads++
    try {
      const bytes = await readBufferAt(fh, length, offset)
      if (!bytes || bytes.byteLength !== entry.payload.uploadedBytesSize)
        return undefined
      return bytes
    }
    catch {
      return undefined
    }
    finally {
      this.activeReads--
      if (this.activeReads === 0 && this.resolveReadsDrained) {
        const resolve = this.resolveReadsDrained
        this.resolveReadsDrained = null
        resolve()
      }
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise)
      return this.disposePromise
    this.disposed = true
    this.entries.clear()
    this.pendingChunks = []
    this.pendingBytes = 0
    process.removeListener('exit', this.onExit)
    this.disposePromise = this.closeAndUnlink()
    return this.disposePromise
  }

  private async closeAndUnlink(): Promise<void> {
    await this.writeQueue.catch(() => undefined)
    if (this.activeReads > 0) {
      await new Promise<void>((resolve) => {
        this.resolveReadsDrained = resolve
      })
    }
    const fh = this.fileHandle
    this.fileHandle = null
    if (fh)
      await fh.close().catch(() => undefined)
    if (this.packCreated && this.packPath) {
      const pathToUnlink = this.packPath
      this.packCreated = false
      await unlink(pathToUnlink).catch(() => undefined)
    }
  }

  private disposeSync(): void {
    if (this.disposed)
      return
    this.disposed = true
    this.entries.clear()
    this.pendingChunks = []
    this.pendingBytes = 0
    const fh = this.fileHandle
    this.fileHandle = null
    if (fh && typeof fh.fd === 'number' && fh.fd >= 0) {
      try {
        closeSync(fh.fd)
      }
      catch {
        // Best effort: handle may already be closed.
      }
    }
    if (this.packCreated && this.packPath) {
      const pathToUnlink = this.packPath
      this.packCreated = false
      try {
        unlinkSync(pathToUnlink)
      }
      catch {
        // Best effort: the OS cleans its temp directory eventually.
      }
    }
  }
}
