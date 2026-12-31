/**
 * Real workerd (Miniflare) contract tests for `bundle_zip.ts` and `inspectBundle`
 * (`upload_session.ts`) verifying `node:zlib` (`inflateRawSync`, `maxOutputLength`)
 * and `node:crypto` (`createHash('sha256')`) under the production API Worker
 * compatibility date and flags.
 */
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import AdmZip from 'adm-zip'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'

const REPO = resolve(import.meta.dirname, '..')

function buildZip(files: Record<string, string | Buffer>): Uint8Array {
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(files))
    zip.addFile(name, Buffer.isBuffer(content) ? content : Buffer.from(content))
  return new Uint8Array(zip.toBuffer())
}

describe('bundle_zip and inspectBundle in real workerd (Miniflare)', () => {
  let mf: Miniflare

  beforeAll(async () => {
    const bundleZipAbs = resolve(REPO, 'backend/functions/_backend/utils/bundle_zip.ts')
    const uploadSessionAbs = resolve(REPO, 'backend/functions/_backend/public/bundle/upload_session.ts')
    const bundleStorageAbs = resolve(REPO, 'backend/functions/_backend/utils/bundle_storage.ts')

    const workerEntry = `
      import { deflateRawSync } from 'node:zlib'
      import {
        BundleZipError,
        entryDataFromBuffer,
        extractDeltaPack,
        inflateEntry,
        readZipDirectory,
        sha256Hex,
      } from '${bundleZipAbs}'
      import { inspectBundle } from '${uploadSessionAbs}'
      import { bundleStorage } from '${bundleStorageAbs}'

      const blobs = new Map()
      bundleStorage.getObjectRange = async (_c, path, offset, length) => {
        const bytes = blobs.get(path)
        if (!bytes) throw new Error('missing ' + path)
        return bytes.subarray(offset, offset + length)
      }
      bundleStorage.readObjectStream = async (_c, path) => {
        const bytes = blobs.get(path)
        if (!bytes) return null
        return new Response(bytes)
      }

      function catchZip(fn) {
        try {
          fn()
          return { threw: false }
        }
        catch (error) {
          return {
            threw: true,
            isBundleZipError: error instanceof BundleZipError,
            code: error?.code ?? error?.cause?.error ?? null,
            message: error?.message ?? String(error),
          }
        }
      }

      export default {
        async fetch(request) {
          const url = new URL(request.url)
          const body = new Uint8Array(await request.arrayBuffer())

          if (url.pathname === '/sha256-parity') {
            const samples = [
              new Uint8Array(0),
              new TextEncoder().encode('capgo-workerd-sha256'),
              body,
            ]
            const checks = []
            for (const sample of samples) {
              const subtle = await crypto.subtle.digest('SHA-256', sample)
              const webHex = Array.from(new Uint8Array(subtle), b => b.toString(16).padStart(2, '0')).join('')
              checks.push({ nodeHex: sha256Hex(sample), webHex, match: sha256Hex(sample) === webHex })
            }
            const outer = new Uint8Array(body.byteLength + 24).fill(0x5A)
            outer.set(body, 7)
            const subarrayMatch = sha256Hex(outer.subarray(7, 7 + body.byteLength)) === sha256Hex(body)
            return Response.json({ checks, subarrayMatch })
          }

          if (url.pathname === '/inflate-edges') {
            const emptyComp = deflateRawSync(new Uint8Array(0))
            const emptyOut = inflateEntry(
              { name: 'empty.txt', method: 8, flags: 0, crc32: 0, compressedSize: emptyComp.byteLength, uncompressedSize: 0, localHeaderOffset: 0, isDirectory: false },
              emptyComp,
            )

            const oneByteComp = deflateRawSync(new Uint8Array([0x41]))
            const lyingZeroOneByte = catchZip(() => inflateEntry(
              { name: 'zero1.js', method: 8, flags: 0, crc32: 0, compressedSize: oneByteComp.byteLength, uncompressedSize: 0, localHeaderOffset: 0, isDirectory: false },
              oneByteComp,
            ))

            const hugeBombComp = deflateRawSync(new Uint8Array(10 * 1024 * 1024).fill(0x61))
            const zipBombLying = catchZip(() => inflateEntry(
              { name: 'bomb.js', method: 8, flags: 0, crc32: 0, compressedSize: hugeBombComp.byteLength, uncompressedSize: 20_000, localHeaderOffset: 0, isDirectory: false },
              hugeBombComp,
            ))

            const sample = new TextEncoder().encode('workerd-deflate-test '.repeat(200))
            const sampleComp = deflateRawSync(sample)
            const truncated = catchZip(() => inflateEntry(
              { name: 'trunc.js', method: 8, flags: 0, crc32: 0, compressedSize: sampleComp.byteLength - 4, uncompressedSize: sample.byteLength, localHeaderOffset: 0, isDirectory: false },
              sampleComp.subarray(0, sampleComp.byteLength - 4),
            ))

            const corruptBytes = new Uint8Array([0xFF, 0xFF, 0xFF, 0xFF])
            const corrupted = catchZip(() => inflateEntry(
              { name: 'corrupt.js', method: 8, flags: 0, crc32: 0, compressedSize: corruptBytes.byteLength, uncompressedSize: 64, localHeaderOffset: 0, isDirectory: false },
              corruptBytes,
            ))

            const sizeMismatch = catchZip(() => inflateEntry(
              { name: 'mismatch.js', method: 8, flags: 0, crc32: 0, compressedSize: sampleComp.byteLength, uncompressedSize: sample.byteLength + 5, localHeaderOffset: 0, isDirectory: false },
              sampleComp,
            ))

            const trailingBytes = new Uint8Array(sampleComp.byteLength + 3)
            trailingBytes.set(sampleComp, 0)
            trailingBytes.set([0xFF, 0xFF, 0xFF], sampleComp.byteLength)
            const trailingJunk = catchZip(() => inflateEntry(
              { name: 'trailing.js', method: 8, flags: 0, crc32: 0, compressedSize: trailingBytes.byteLength, uncompressedSize: sample.byteLength, localHeaderOffset: 0, isDirectory: false },
              trailingBytes,
            ))

            const outer = new Uint8Array(sampleComp.byteLength + 16).fill(0xEE)
            outer.set(sampleComp, 5)
            const subarrayOut = inflateEntry(
              { name: 'slice.js', method: 8, flags: 0, crc32: 0, compressedSize: sampleComp.byteLength, uncompressedSize: sample.byteLength, localHeaderOffset: 0, isDirectory: false },
              outer.subarray(5, 5 + sampleComp.byteLength),
            )

            return Response.json({
              emptyLen: emptyOut.byteLength,
              lyingZeroOneByte,
              zipBombLying,
              truncated,
              corrupted,
              sizeMismatch,
              trailingJunk,
              subarrayOk: sha256Hex(subarrayOut) === sha256Hex(sample),
            })
          }

          if (url.pathname === '/extract-delta-pack') {
            const result = extractDeltaPack(body, { hasSessionKey: false, maxEntries: 100, maxPayloadBytes: 1024 * 1024 })
            return Response.json({
              files: result.files.map(file => ({
                file_name: file.file_name,
                file_hash: file.file_hash,
                sha256: file.sha256,
                byteLength: file.payload.byteLength,
              })),
            })
          }

          if (url.pathname === '/inspect-bundle') {
            const key = 'workerd-inspect-bundle.zip'
            blobs.set(key, body)
            const result = await inspectBundle(
              { env: {}, req: { url: 'https://api.capgo.app/bundle/upload/complete' }, get: () => 'req-workerd' },
              {
                v: 1,
                apikey_id: 1,
                user_id: '00000000-0000-0000-0000-000000000002',
                app_id: 'com.workerd.test',
                owner_org: '00000000-0000-0000-0000-000000000001',
                version_id: 1,
                version: '1.0.0',
                bundle_path: 'orgs/o/apps/a/1.0.0.zip',
                upload_path: key,
                encrypted: false,
                checksum_algorithm: 'sha256',
                delta: 'server',
                index_check: true,
                notify_check: true,
                checksum_check: false,
                channels: [{ name: 'prod', compatibility: 'compatible', incompatible_count: 0 }],
                self_assign: false,
                delete_linked_bundle: false,
                accept_incompatible: false,
                compat: { ignore_metadata_check: true, auto_min_update_version: false, fail_on_incompatible: false },
              },
              { size: body.byteLength, etag: 'etag-1', lastModified: null },
            )
            blobs.delete(key)
            return Response.json({
              checksum: result.checksum,
              deltaFiles: result.deltaFiles?.map(file => ({
                file_name: file.file_name,
                compression: file.compression,
                file_hash: file.file_hash,
                sha256: file.sha256,
                byteLength: file.payload.byteLength,
              })),
            })
          }

          return new Response('not found', { status: 404 })
        },
      }
    `

    const built = await build({
      stdin: { contents: workerEntry, resolveDir: REPO, loader: 'ts' },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      target: 'es2024',
      conditions: ['workerd', 'worker', 'import', 'default'],
      mainFields: ['module', 'main'],
      external: ['node:*', 'cloudflare:*'],
      logLevel: 'silent',
    })
    const code = built.outputFiles[0]!.text

    mf = new Miniflare({
      workers: [{
        config: {
          name: 'bundle-zip-workerd',
          compatibilityDate: COMPATIBILITY_DATE,
          compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
          manifest: {
            mainModule: 'worker.mjs',
            modules: { 'worker.mjs': { type: 'esm', contents: code } },
          },
        },
      }],
    })
    await mf.ready
  }, 60_000)

  afterAll(async () => {
    await mf?.dispose()
  })

  it('matches WebCrypto SHA-256 via node:crypto in workerd', async () => {
    const payload = Uint8Array.from({ length: 2048 }, (_, i) => (i * 31 + 7) & 0xFF)
    const response = await mf.dispatchFetch('http://bundle-zip.test/sha256-parity', { method: 'POST', body: payload })
    expect(response.status).toBe(200)
    const data = await response.json() as { checks: Array<{ match: boolean }>, subarrayMatch: boolean }
    expect(data.checks.every(check => check.match)).toBe(true)
    expect(data.subarrayMatch).toBe(true)
  })

  it('enforces maxOutputLength zip-bomb, empty, truncated, corrupt, and size-mismatch guards in workerd', async () => {
    const response = await mf.dispatchFetch('http://bundle-zip.test/inflate-edges', { method: 'POST' })
    expect(response.status).toBe(200)
    const data = await response.json() as Record<string, any>
    expect(data.emptyLen).toBe(0)
    expect(data.lyingZeroOneByte).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.lyingZeroOneByte.message).toContain('inflates past its declared size')
    expect(data.zipBombLying).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.zipBombLying.message).toContain('inflates past its declared size')
    expect(data.truncated).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.truncated.message).toContain('cannot be decompressed')
    expect(data.corrupted).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.corrupted.message).toContain('cannot be decompressed')
    expect(data.sizeMismatch).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.sizeMismatch.message).toContain('has an invalid size')
    expect(data.trailingJunk).toMatchObject({ threw: true, isBundleZipError: true, code: 'invalid_zip' })
    expect(data.trailingJunk.message).toContain('cannot be decompressed')
    expect(data.subarrayOk).toBe(true)
  })

  it('extracts a delta pack and runs inspectBundle end to end in workerd', async () => {
    const smallJs = Buffer.from('CapacitorUpdater.notifyAppReady()')
    const compressibleJs = Buffer.from('export const chunk = "compressible";\n'.repeat(400))
    const seed = createHash('sha512').update('workerd-incompressible').digest()
    const incompressibleBin = Buffer.concat(Array.from({ length: 160 }, (_, i) => createHash('sha512').update(seed).update(String(i)).digest()))

    const bundleBytes = buildZip({
      'index.html': '<html><script src="assets/app.js"></script></html>',
      'assets/app.js': smallJs,
      'assets/large.js': compressibleJs,
      'assets/data.bin': incompressibleBin,
    })

    const inspectRes = await mf.dispatchFetch('http://bundle-zip.test/inspect-bundle', { method: 'POST', body: bundleBytes })
    expect(inspectRes.status).toBe(200)
    const inspected = await inspectRes.json() as {
      checksum: string
      deltaFiles: Array<{ file_name: string, compression: string, file_hash: string, sha256: string, byteLength: number }>
    }
    expect(inspected.checksum).toBe(createHash('sha256').update(bundleBytes).digest('hex'))
    const byName = new Map(inspected.deltaFiles.map(file => [file.file_name, file]))
    expect(byName.get('assets/app.js')).toMatchObject({
      compression: 'none',
      file_hash: createHash('sha256').update(smallJs).digest('hex'),
      sha256: createHash('sha256').update(smallJs).digest('hex'),
    })
    expect(byName.get('assets/data.bin')).toMatchObject({
      compression: 'none',
      file_hash: createHash('sha256').update(incompressibleBin).digest('hex'),
      sha256: createHash('sha256').update(incompressibleBin).digest('hex'),
    })
    expect(byName.get('assets/large.js.br')).toMatchObject({
      compression: 'brotli',
      file_hash: createHash('sha256').update(compressibleJs).digest('hex'),
    })
    expect(byName.get('assets/large.js.br')!.sha256).not.toBe(byName.get('assets/large.js.br')!.file_hash)

    const blobHash = createHash('sha256').update(smallJs).digest('hex')
    const packBytes = buildZip({
      'capgo-delta-manifest.json': JSON.stringify({
        protocol_version: 1,
        file_hash_format: 'sha256_hex',
        delta_encryption: { enabled: false },
        entries: [{
          id: 0,
          file_name: 'assets/app.js',
          file_hash: blobHash,
          compression: 'none',
          uploaded_bytes_sha256: blobHash,
          uploaded_bytes_size: smallJs.byteLength,
          pack_path: 'files/0',
        }],
      }),
      'files/0': smallJs,
    })
    const packRes = await mf.dispatchFetch('http://bundle-zip.test/extract-delta-pack', { method: 'POST', body: packBytes })
    expect(packRes.status).toBe(200)
    const packed = await packRes.json() as { files: Array<{ file_name: string, file_hash: string, sha256: string, byteLength: number }> }
    expect(packed.files).toEqual([{
      file_name: 'assets/app.js',
      file_hash: blobHash,
      sha256: blobHash,
      byteLength: smallJs.byteLength,
    }])
  })
})
