import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chdir, cwd } from 'node:process'
import { createRSA, decryptChecksumV3, decryptChecksumV4, generateSessionKey, toPrivateKeyObject } from '../../src/api/crypto'
import { RSA_WORKER_SIGN_THRESHOLD } from '../../src/api/rsa-pool'
import { generateDeltaManifest, prepareManifestUploadEntries } from '../../src/bundle/partial'
import { runWithUploadReporter } from '../../src/bundle/reporter'

const quietReporter: UploadReporter = {
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
  intro: () => {},
  outro: () => {},
  spinner: () => ({ start: () => {}, message: () => {}, stop: () => {}, error: () => {} }),
}

function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

describe('RSA KeyObject reuse and worker_threads parallel signing', () => {
  const { publicKey, privateKey } = createRSA()
  const keyObj = toPrivateKeyObject(privateKey)

  it('signs encrypted delta manifests end-to-end with V3 and V4 across >= 64 files', async () => {
    const originalCwd = cwd()
    const root = await mkdtemp(join(tmpdir(), 'capgo-rsa-delta-'))
    try {
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'rsa-delta-fixture',
        version: '1.0.0',
        dependencies: { '@capgo/capacitor-updater': '9.0.0' },
      }))
      await mkdir(join(root, 'node_modules', '@capgo', 'capacitor-updater'), { recursive: true })
      await writeFile(
        join(root, 'node_modules', '@capgo', 'capacitor-updater', 'package.json'),
        JSON.stringify({ name: '@capgo/capacitor-updater', version: '9.0.0' }),
      )

      const distDir = join(root, 'dist')
      await mkdir(distDir, { recursive: true })
      const fileCount = RSA_WORKER_SIGN_THRESHOLD + 16
      const expectedPlainHashes = new Map<string, string>()
      for (let i = 0; i < fileCount; i++) {
        const name = `chunk-${i}.js`
        const body = `export const id = ${i};\n`
        await writeFile(join(distDir, name), body)
        expectedPlainHashes.set(name, sha256Hex(body))
      }

      chdir(root)
      // V3 via generateDeltaManifest
      const v3Manifest = await runWithUploadReporter(quietReporter, () =>
        generateDeltaManifest(distDir, 'v2', privateKey, 'v3'))
      expect(v3Manifest).toHaveLength(fileCount)
      for (const entry of v3Manifest) {
        expect(decryptChecksumV3(entry.hash, publicKey)).toBe(expectedPlainHashes.get(entry.file))
      }

      // V4 via generateDeltaManifest + prepareManifestUploadEntries
      const v4Manifest = await runWithUploadReporter(quietReporter, () =>
        generateDeltaManifest(distDir, 'v2', privateKey, 'v4'))
      const { sessionKey, ivSessionKey } = generateSessionKey(keyObj)
      const prepared = await runWithUploadReporter(quietReporter, () =>
        prepareManifestUploadEntries(
          v4Manifest,
          distDir,
          { sessionKey, ivSessionKey, checksumV4PrivateKey: privateKey },
          { disableBrotli: true } as OptionsUpload,
        ))
      expect(prepared).toHaveLength(fileCount)
      for (const entry of prepared) {
        const decrypted = decryptChecksumV4(entry.file_hash, publicKey)
        expect(decrypted).not.toBeNull()
        expect(decrypted!.plainSha256Hex).toBe(expectedPlainHashes.get(entry.file_name))
        expect(decrypted!.ciphertextSha256Hex).toBe(entry.uploaded_bytes_sha256)
      }
    }
    finally {
      chdir(originalCwd)
      await rm(root, { recursive: true, force: true })
    }
  })
})
