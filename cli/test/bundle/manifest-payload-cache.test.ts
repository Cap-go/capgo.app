import type { ResolvedManifestUpload } from '../../src/bundle/manifest-upload'
import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import {
  DEFAULT_PACK_FLUSH_THRESHOLD_BYTES,
  ManifestPayloadCache,
} from '../../src/bundle/manifest-payload-cache'
import { prepareManifestUploadEntries, uploadPartial } from '../../src/bundle/partial'
import { runWithUploadReporter } from '../../src/bundle/reporter'
import { runWorkerPool } from '../../src/shared/worker-pool'

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makePayload(fileName: string, bytes: Buffer, compression: 'none' | 'brotli' = 'none') {
  return {
    fileName,
    compression,
    uploadedBytesSha256: sha256(bytes),
    uploadedBytesSize: bytes.byteLength,
  }
}

function silentReporter(): UploadReporter {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    spinner: () => ({
      start: () => {},
      message: () => {},
      stop: () => {},
      error: () => {},
    }),
  } as unknown as UploadReporter
}

describe('ManifestPayloadCache', () => {
  it('writes transformed entries into a single pack file and unlinks it on dispose', async () => {
    const cache = await ManifestPayloadCache.create({ flushThresholdBytes: 1024 })
    try {
      expect(cache.size).toBe(0)
      expect(cache.packFilePath).toBeUndefined()

      const samples = Array.from({ length: 40 }, (_, i) =>
        Buffer.from(`payload-${i}-`.repeat(10 + (i % 17))))

      for (let i = 0; i < samples.length; i++)
        await cache.set(i, makePayload(`file-${i}.js.br`, samples[i]!, 'brotli'), samples[i]!)

      expect(cache.size).toBe(samples.length)
      const packPath = cache.packFilePath
      expect(packPath).toBeDefined()
      expect(existsSync(packPath!)).toBe(true)

      for (let i = 0; i < samples.length; i++) {
        const meta = cache.get(i)
        expect(meta?.fileName).toBe(`file-${i}.js.br`)
        const got = await cache.read(i)
        expect(got?.equals(samples[i]!)).toBe(true)
      }

      // Overwriting an existing entry returns the latest bytes.
      const updated = Buffer.from('updated-entry-bytes-v2')
      await cache.set(0, makePayload('file-0-v2.js.br', updated, 'brotli'), updated)
      expect(cache.get(0)?.fileName).toBe('file-0-v2.js.br')
      expect((await cache.read(0))?.equals(updated)).toBe(true)
      expect(cache.size).toBe(samples.length)

      // Missing entries return undefined.
      expect(cache.get(9999)).toBeUndefined()
      expect(await cache.read(9999)).toBeUndefined()

      // Mismatched declared size returns undefined.
      const badMeta = { ...makePayload('bad.js', Buffer.from('abc')), uploadedBytesSize: 99 }
      await cache.set(500, badMeta, Buffer.from('abc'))
      expect(await cache.read(500)).toBeUndefined()

      await cache.dispose()
      expect(existsSync(packPath!)).toBe(false)
      expect(cache.packFilePath).toBeUndefined()
      expect(cache.size).toBe(0)
      expect(cache.get(0)).toBeUndefined()
      expect(await cache.read(0)).toBeUndefined()
    }
    finally {
      await cache.dispose()
    }
  })

  it('does not retain oversized backing ArrayBuffers for buffered small slices', async () => {
    const cache = await ManifestPayloadCache.create({ flushThresholdBytes: DEFAULT_PACK_FLUSH_THRESHOLD_BYTES })
    try {
      const entryCount = 128
      const sliceOffset = 32
      const sliceLength = 128
      const backingSize = 1024 * 1024 // 1 MB per slice (128 MB total if retained)
      const backingRefs: Array<WeakRef<ArrayBufferLike>> = []

      const makeExpectedBytes = (index: number): Buffer => {
        const expected = Buffer.alloc(sliceLength, (index * 17 + 3) & 0xff)
        expected.writeUInt32BE(index, 0)
        return expected
      }

      const storeOversizedSlice = async (index: number): Promise<void> => {
        const backing = Buffer.alloc(backingSize)
        const expected = makeExpectedBytes(index)
        expected.copy(backing, sliceOffset)
        backingRefs.push(new WeakRef(backing.buffer))
        const slice = backing.subarray(sliceOffset, sliceOffset + sliceLength)
        await cache.set(index, makePayload(`slice-${index}.js.br`, slice, 'brotli'), slice)
      }

      for (let i = 0; i < entryCount; i++)
        await storeOversizedSlice(i)

      // Total payload is 16 KB (< 4 MB threshold), so entries remain buffered in memory.
      expect(cache.size).toBe(entryCount)
      expect(cache.packFilePath).toBeUndefined()

      // Force garbage collection and verify the 1 MB backing ArrayBuffers were not pinned.
      if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') {
        Bun.gc(true)
        await new Promise(resolve => setTimeout(resolve, 10))
        Bun.gc(true)
      }
      else if (typeof (globalThis as { gc?: () => void }).gc === 'function') {
        ;(globalThis as { gc: () => void }).gc()
        await new Promise(resolve => setTimeout(resolve, 10))
        ;(globalThis as { gc: () => void }).gc()
      }

      const retainedCount = backingRefs.filter(ref => ref.deref() !== undefined).length
      expect(retainedCount).toBeLessThan(entryCount / 4)

      // Verify all buffered slices still flush and read back byte-for-byte intact.
      for (let i = 0; i < entryCount; i++) {
        const got = await cache.read(i)
        expect(got).toBeDefined()
        expect(got!.equals(makeExpectedBytes(i))).toBe(true)
      }
    }
    finally {
      await cache.dispose()
    }
  })

  it('flushes buffered writes automatically before any read', async () => {
    const cache = await ManifestPayloadCache.create({ flushThresholdBytes: DEFAULT_PACK_FLUSH_THRESHOLD_BYTES })
    try {
      const a = Buffer.from('buffered-entry-alpha')
      const b = Buffer.from('buffered-entry-beta-123456')
      await cache.set(1, makePayload('a.js.br', a, 'brotli'), a)
      await cache.set(2, makePayload('b.js.br', b, 'brotli'), b)

      // Still buffered below 4 MB threshold: no pack file created yet.
      expect(cache.packFilePath).toBeUndefined()

      // Concurrent reads trigger a single flush before positional reads.
      const [gotA, gotB, gotA2] = await Promise.all([
        cache.read(1),
        cache.read(2),
        cache.read(1),
      ])
      expect(cache.packFilePath).toBeDefined()
      expect(existsSync(cache.packFilePath!)).toBe(true)
      expect(gotA?.equals(a)).toBe(true)
      expect(gotB?.equals(b)).toBe(true)
      expect(gotA2?.equals(a)).toBe(true)
    }
    finally {
      await cache.dispose()
    }
  })

  it('handles 50+ concurrent positional reads without offset races', async () => {
    const cache = await ManifestPayloadCache.create({ flushThresholdBytes: 16 * 1024 })
    try {
      const count = 250
      const expected = Array.from({ length: count }, (_, i) => {
        const size = 1 + ((i * 997) % 16_384)
        const buf = Buffer.alloc(size)
        buf.fill((i * 13 + 7) & 0xff)
        if (size >= 4)
          buf.writeUInt32BE(i, 0)
        return buf
      })

      // Write concurrently from a worker pool as prepareManifestUploadEntries does.
      await runWorkerPool(count, 8, async (i) => {
        await cache.set(i, makePayload(`entry-${i}.bin`, expected[i]!, 'brotli'), expected[i]!)
      })

      // Read all entries concurrently in scrambled order (twice each = 500 concurrent reads).
      const readOrder = Array.from({ length: count * 2 }, (_, idx) => (idx * 73) % count)
      await runWorkerPool(readOrder.length, 64, async (idx) => {
        const id = readOrder[idx]!
        const got = await cache.read(id)
        expect(got).toBeDefined()
        expect(got!.byteLength).toBe(expected[id]!.byteLength)
        expect(got!.equals(expected[id]!)).toBe(true)
      })
    }
    finally {
      await cache.dispose()
    }
  })

  it('supports zero-copy sourcePath references without creating a pack file or deleting source files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-cache-source-'))
    const cache = await ManifestPayloadCache.create()
    try {
      const sourceA = join(dir, 'asset-a.txt')
      const sourceB = join(dir, 'asset-b.bin')
      const bytesA = Buffer.from('untransformed source payload A')
      const bytesB = randomBytes(4096)
      await writeFile(sourceA, bytesA)
      await writeFile(sourceB, bytesB)

      cache.setSource(0, makePayload('asset-a.txt', bytesA, 'none'), sourceA)
      cache.setSource(1, makePayload('asset-b.bin', bytesB, 'none'), sourceB)

      expect(cache.size).toBe(2)
      expect(cache.packFilePath).toBeUndefined()

      expect((await cache.read(0))?.equals(bytesA)).toBe(true)
      expect((await cache.read(1))?.equals(bytesB)).toBe(true)
      expect(cache.packFilePath).toBeUndefined()

      // Same-size mutation on disk must be caught by SHA-256 verification.
      const mutatedSameSize = Buffer.from('UNTRANSFORMED source payload A')
      expect(mutatedSameSize.byteLength).toBe(bytesA.byteLength)
      await writeFile(sourceA, mutatedSameSize)
      expect(await cache.read(0)).toBeUndefined()

      // Deleted source file returns undefined cleanly.
      await rm(sourceB)
      expect(await cache.read(1)).toBeUndefined()

      // Restore sourceB and verify dispose() NEVER deletes source files.
      await writeFile(sourceB, bytesB)
      cache.setSource(2, makePayload('asset-b.bin', bytesB, 'none'), sourceB)
      await cache.dispose()

      expect(existsSync(sourceA)).toBe(true)
      expect(existsSync(sourceB)).toBe(true)
      expect((await readFile(sourceB)).equals(bytesB)).toBe(true)
    }
    finally {
      await cache.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handles 0-byte files cleanly for both pack entries and sourcePath references', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-cache-empty-'))
    const cache = await ManifestPayloadCache.create()
    try {
      const emptyBuf = Buffer.alloc(0)
      const emptyPath = join(dir, 'empty.txt')
      await writeFile(emptyPath, emptyBuf)

      await cache.set(0, makePayload('empty-pack.txt', emptyBuf, 'none'), emptyBuf)
      cache.setSource(1, makePayload('empty-source.txt', emptyBuf, 'none'), emptyPath)

      expect(cache.packFilePath).toBeUndefined()
      const gotPack = await cache.read(0)
      const gotSource = await cache.read(1)
      expect(gotPack).toBeDefined()
      expect(gotPack!.byteLength).toBe(0)
      expect(gotSource).toBeDefined()
      expect(gotSource!.byteLength).toBe(0)

      // Growing the empty source file on disk invalidates the cached source entry.
      await writeFile(emptyPath, Buffer.from('non-empty'))
      expect(await cache.read(1)).toBeUndefined()
      // Pack-stored empty entry remains empty.
      expect((await cache.read(0))?.byteLength).toBe(0)
    }
    finally {
      await cache.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handles >4 MB single payloads alongside small entries with bounded buffering', async () => {
    const cache = await ManifestPayloadCache.create()
    try {
      const smallBefore = Buffer.from('before-large-chunk')
      const largePayload = randomBytes(5 * 1024 * 1024 + 137)
      const smallAfter = Buffer.from('after-large-chunk')

      await cache.set(0, makePayload('before.bin', smallBefore, 'none'), smallBefore)
      await cache.set(1, makePayload('large.bin', largePayload, 'none'), largePayload)
      await cache.set(2, makePayload('after.bin', smallAfter, 'none'), smallAfter)

      const packPath = cache.packFilePath
      expect(packPath).toBeDefined()
      expect(existsSync(packPath!)).toBe(true)

      const [gotBefore, gotLarge, gotAfter] = await Promise.all([
        cache.read(0),
        cache.read(1),
        cache.read(2),
      ])
      expect(gotBefore?.equals(smallBefore)).toBe(true)
      expect(gotLarge?.equals(largePayload)).toBe(true)
      expect(gotAfter?.equals(smallAfter)).toBe(true)

      const packStat = await stat(packPath!)
      expect(packStat.size).toBe(smallBefore.byteLength + largePayload.byteLength + smallAfter.byteLength)
    }
    finally {
      await cache.dispose()
    }
  })

  it('handles idempotent and concurrent dispose() calls safely while reads are in flight', async () => {
    const cache = await ManifestPayloadCache.create({ flushThresholdBytes: 512 })
    const payloads = Array.from({ length: 30 }, (_, i) => randomBytes(2048 + i))
    for (let i = 0; i < payloads.length; i++)
      await cache.set(i, makePayload(`item-${i}.bin`, payloads[i]!, 'brotli'), payloads[i]!)

    const packPath = cache.packFilePath!
    expect(existsSync(packPath)).toBe(true)

    // Start reads and immediately trigger multiple concurrent dispose() calls.
    const reads = Promise.all(payloads.map((_, i) => cache.read(i)))
    const disposes = Promise.all([cache.dispose(), cache.dispose(), cache.dispose()])

    const [readResults] = await Promise.all([reads, disposes])
    // Every read must either return exact bytes or undefined (never throw EBADF / ERR_INVALID_STATE).
    for (let i = 0; i < readResults.length; i++) {
      const bytes = readResults[i]
      if (bytes !== undefined)
        expect(bytes.equals(payloads[i]!)).toBe(true)
    }
    expect(existsSync(packPath)).toBe(false)

    // Further calls after dispose are safe no-ops.
    await cache.set(99, makePayload('after.bin', Buffer.from('x')), Buffer.from('x'))
    cache.setSource(100, makePayload('after-src.bin', Buffer.from('y')), packPath)
    expect(cache.size).toBe(0)
    expect(cache.packFilePath).toBeUndefined()
    await cache.dispose()
  })

  it('cleans up the pack file on process exit if dispose() was never called', () => {
    const modulePath = join(import.meta.dir, '../../src/bundle/manifest-payload-cache.ts')
    const script = `
      import { ManifestPayloadCache } from ${JSON.stringify(modulePath)};
      const cache = await ManifestPayloadCache.create({ flushThresholdBytes: 8 });
      const data = Buffer.from('leaked-without-dispose-test-payload');
      await cache.set(0, { fileName: 'x', compression: 'none', uploadedBytesSha256: '0'.repeat(64), uploadedBytesSize: data.byteLength }, data);
      await cache.flush();
      console.log(cache.packFilePath);
    `
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    expect(res.status).toBe(0)
    const packPath = res.stdout.trim()
    expect(packPath.length).toBeGreaterThan(0)
    expect(existsSync(packPath)).toBe(false)
  })

  it('uses zero-copy sourcePath for unencrypted untransformed files and pack storage for brotli/encrypted files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-cache-e2e-'))
    try {
      const empty = Buffer.alloc(0)
      const small = Buffer.from('small untransformed asset')
      const precompressed = Buffer.alloc(12_000, 0x55)
      const compressible = Buffer.from('export const repeated = "delta-brotli-content";\n'.repeat(400))

      await writeFile(join(dir, 'empty.txt'), empty)
      await writeFile(join(dir, 'small.js'), small)
      await writeFile(join(dir, 'photo.jpg'), precompressed)
      await writeFile(join(dir, 'app.js'), compressible)

      const manifest = [
        { file: 'empty.txt', hash: sha256(empty) },
        { file: 'small.js', hash: sha256(small) },
        { file: 'photo.jpg', hash: sha256(precompressed) },
        { file: 'app.js', hash: sha256(compressible) },
      ]

      // 1. All untransformed (disableBrotli: true, unencrypted) -> zero pack file created!
      const sourceOnlyCache = await ManifestPayloadCache.create()
      try {
        const entries = await prepareManifestUploadEntries(
          manifest,
          dir,
          undefined,
          { disableBrotli: true } as OptionsUpload,
          undefined,
          sourceOnlyCache,
        )
        expect(sourceOnlyCache.packFilePath).toBeUndefined()
        for (const entry of entries) {
          const got = await sourceOnlyCache.read(entry.id)
          expect(got?.byteLength).toBe(entry.uploaded_bytes_size)
          expect(sha256(got!)).toBe(entry.uploaded_bytes_sha256)
        }
        expect(sourceOnlyCache.packFilePath).toBeUndefined()
      }
      finally {
        await sourceOnlyCache.dispose()
      }
      // Source files must remain intact after dispose().
      expect((await readFile(join(dir, 'small.js'))).equals(small)).toBe(true)

      // 2. Mixed unencrypted (only app.js compresses with Brotli -> only compressed bytes hit the pack file).
      const mixedCache = await ManifestPayloadCache.create()
      try {
        const entries = await prepareManifestUploadEntries(
          manifest,
          dir,
          undefined,
          {} as OptionsUpload,
          undefined,
          mixedCache,
        )
        expect(entries[3]!.compression).toBe('brotli')
        expect(entries[0]!.compression).toBe('none')
        expect(entries[1]!.compression).toBe('none')
        expect(entries[2]!.compression).toBe('none')

        await mixedCache.flush()
        expect(mixedCache.packFilePath).toBeDefined()
        const packStat = await stat(mixedCache.packFilePath!)
        // Pack file only holds the single brotli-compressed entry, not the 12 KB photo.jpg!
        expect(packStat.size).toBe(entries[3]!.uploaded_bytes_size)

        for (const entry of entries) {
          const got = await mixedCache.read(entry.id)
          expect(got?.byteLength).toBe(entry.uploaded_bytes_size)
          expect(sha256(got!)).toBe(entry.uploaded_bytes_sha256)
        }
      }
      finally {
        await mixedCache.dispose()
      }

      // 3. Encrypted bundle -> every entry is encrypted so all bytes go into the pack file (never plaintext sourcePath).
      const encryptedCache = await ManifestPayloadCache.create()
      try {
        const sessionKey = randomBytes(16)
        const ivSessionKey = `${randomBytes(16).toString('base64')}:dummy`
        const entries = await prepareManifestUploadEntries(
          manifest.map(item => ({ ...item })),
          dir,
          { sessionKey, ivSessionKey },
          {} as OptionsUpload,
          undefined,
          encryptedCache,
        )
        await encryptedCache.flush()
        expect(encryptedCache.packFilePath).toBeDefined()
        const packStat = await stat(encryptedCache.packFilePath!)
        const totalUploadedBytes = entries.reduce((sum, entry) => sum + entry.uploaded_bytes_size, 0)
        expect(packStat.size).toBe(totalUploadedBytes)

        for (const entry of entries) {
          const got = await encryptedCache.read(entry.id)
          expect(got?.byteLength).toBe(entry.uploaded_bytes_size)
          expect(sha256(got!)).toBe(entry.uploaded_bytes_sha256)
        }
      }
      finally {
        await encryptedCache.dispose()
      }
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects uploadPartial when a zero-copy source file changes in-place with the same byte length', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'capgo-cache-tamper-'))
    const cache = await ManifestPayloadCache.create()
    try {
      const original = Buffer.from('original-bytes-1234')
      const tampered = Buffer.from('TAMPERED-bytes-1234')
      expect(tampered.byteLength).toBe(original.byteLength)

      await writeFile(join(dir, 'index.js'), original)
      const manifest = [{ file: 'index.js', hash: sha256(original) }]
      const entries = await prepareManifestUploadEntries(
        manifest,
        dir,
        undefined,
        { disableBrotli: true } as OptionsUpload,
        undefined,
        cache,
      )

      // Mutate source file in-place with identical length before uploadPartial reads it.
      await writeFile(join(dir, 'index.js'), tampered)

      const manifestUpload: ResolvedManifestUpload = {
        response: {
          protocol_version: 1,
          version_id: 1,
          default_action: 'upload',
          default_s3_path_prefix: 'orgs/org/apps/app/delta/',
          upload_targets: [],
          entries: [],
        },
        entries: [{
          request: entries[0]!,
          action: 'upload',
          s3Path: 'orgs/org/apps/app/delta/0_index.js',
          uploadTarget: {
            id: 'default',
            upload_url: 'https://files.example.test/tus',
            existence_check_url_prefix: 'https://files.example.test/read/',
            authorization: { header_name: 'Authorization', prefix: 'Bearer ' },
          },
          uploadAuthorization: { headerName: 'Authorization', value: 'Bearer token' },
        }],
      }

      await expect(runWithUploadReporter(silentReporter(), () => uploadPartial(
        'api-key',
        manifest,
        dir,
        'com.example.app',
        'org-id',
        undefined,
        { disableBrotli: true, userRequestedDelta: true } as OptionsUpload,
        manifestUpload,
        cache,
      ))).rejects.toThrow('Manifest file changed while preparing the upload')
    }
    finally {
      await cache.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
