import type { ResolvedManifestUpload } from '../../src/bundle/manifest-upload'
import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { ManifestPayloadCache } from '../../src/bundle/manifest-payload-cache'
import { prepareManifestUploadEntries, uploadPartial } from '../../src/bundle/partial'
import { runWithUploadReporter } from '../../src/bundle/reporter'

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
