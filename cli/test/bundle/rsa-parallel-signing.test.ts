import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chdir, cwd, env } from 'node:process'
import {
  createRSA,
  decryptChecksum,
  decryptChecksumV3,
  decryptChecksumV4,
  decryptSource,
  encryptChecksum,
  encryptChecksumV3,
  encryptChecksumV4,
  encryptSource,
  generateSessionKey,
  toPrivateKeyObject,
} from '../../src/api/crypto'
import {
  createRsaV4Signer,
  RSA_WORKER_SIGN_THRESHOLD,
  signChecksumsBatch,
  signChecksumsV4Batch,
} from '../../src/api/rsa-pool'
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

  it('produces identical V2, V3, V4 checksum signatures with KeyObject vs PEM string', () => {
    const plainHex = sha256Hex('hello-capgo')
    const cipherHex = sha256Hex('encrypted-capgo')
    const plainB64 = Buffer.from(plainHex, 'hex').toString('base64')

    const v2Str = encryptChecksum(plainB64, privateKey)
    const v2Key = encryptChecksum(plainB64, keyObj)
    expect(v2Key).toBe(v2Str)
    expect(decryptChecksum(v2Key, publicKey)).toBe(plainB64)

    const v3Str = encryptChecksumV3(plainHex, privateKey)
    const v3Key = encryptChecksumV3(plainHex, keyObj)
    expect(v3Key).toBe(v3Str)
    expect(decryptChecksumV3(v3Key, publicKey)).toBe(plainHex)

    const v4Str = encryptChecksumV4(plainHex, cipherHex, privateKey)
    const v4Key = encryptChecksumV4(plainHex, cipherHex, keyObj)
    expect(v4Key).toBe(v4Str)
    expect(decryptChecksumV4(v4Key, publicKey)).toEqual({
      plainSha256Hex: plainHex,
      ciphertextSha256Hex: cipherHex,
    })

    const { sessionKey, ivSessionKey } = generateSessionKey(keyObj)
    const plaintext = Buffer.from('payload-data')
    const ciphertext = encryptSource(plaintext, sessionKey, ivSessionKey)
    expect(decryptSource(ciphertext, ivSessionKey, publicKey)).toEqual(plaintext)
  })

  it('signs V2 and V3 batches identically across in-process KeyObject and worker_threads pool', async () => {
    const count = RSA_WORKER_SIGN_THRESHOLD + 48
    const hexDigests = Array.from({ length: count }, (_, i) => sha256Hex(`entry-${i}`))
    const b64Digests = hexDigests.map(h => Buffer.from(h, 'hex').toString('base64'))

    // Small batch (< threshold) -> in-process KeyObject
    const v3Small = await signChecksumsBatch('v3', hexDigests.slice(0, 8), privateKey)
    for (let i = 0; i < 8; i++) {
      expect(v3Small[i]).toBe(encryptChecksumV3(hexDigests[i]!, privateKey))
    }

    // Large batch (>= threshold) -> worker_threads pool (both PEM string and KeyObject inputs)
    const v3Parallel = await signChecksumsBatch('v3', hexDigests, privateKey)
    const v3ParallelFromKeyObj = await signChecksumsBatch('v3', hexDigests, keyObj)
    const v2Parallel = await signChecksumsBatch('v2', b64Digests, privateKey)

    expect(v3Parallel).toHaveLength(count)
    expect(v3ParallelFromKeyObj).toEqual(v3Parallel)
    expect(v2Parallel).toHaveLength(count)

    for (let i = 0; i < count; i++) {
      expect(v3Parallel[i]).toBe(encryptChecksumV3(hexDigests[i]!, keyObj))
      expect(decryptChecksumV3(v3Parallel[i]!, publicKey)).toBe(hexDigests[i])
      expect(v2Parallel[i]).toBe(encryptChecksum(b64Digests[i]!, keyObj))
      expect(decryptChecksum(v2Parallel[i]!, publicKey)).toBe(b64Digests[i])
    }
  })

  it('signs V4 batches and streaming pool identically to single-threaded encryptChecksumV4', async () => {
    const count = RSA_WORKER_SIGN_THRESHOLD + 36
    const pairs = Array.from({ length: count }, (_, i) => ({
      plainSha256Hex: sha256Hex(`plain-${i}`),
      ciphertextSha256Hex: sha256Hex(`cipher-${i}`),
    }))

    const batchResults = await signChecksumsV4Batch(pairs, privateKey)
    expect(batchResults).toHaveLength(count)

    const signer = createRsaV4Signer(privateKey, count)
    let streamResults: string[]
    try {
      streamResults = await Promise.all(
        pairs.map(pair => signer.sign(pair.plainSha256Hex, pair.ciphertextSha256Hex)),
      )
      await expect(signer.sign('not-a-sha256', pairs[0]!.ciphertextSha256Hex)).rejects.toThrow(/SHA-256/)
    }
    finally {
      await signer.close()
    }

    for (let i = 0; i < count; i++) {
      const expected = encryptChecksumV4(pairs[i]!.plainSha256Hex, pairs[i]!.ciphertextSha256Hex, keyObj)
      expect(batchResults[i]).toBe(expected)
      expect(streamResults[i]).toBe(expected)
      expect(decryptChecksumV4(streamResults[i]!, publicKey)).toEqual(pairs[i])
    }
  })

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

  it('falls back cleanly to in-process signing without uncaught exceptions when multiple workers crash on startup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-rsa-worker-crash-'))
    try {
      const preloadPath = join(root, 'crash-workers.cjs')
      const crashLogPath = join(root, 'worker-crashes.log')
      const runnerPath = join(root, 'run-fallback.ts')
      const poolPath = join(import.meta.dir, '../../src/api/rsa-pool.ts')
      const cryptoPath = join(import.meta.dir, '../../src/api/crypto.ts')
      await writeFile(preloadPath, `
const { appendFileSync } = require('node:fs');
const { isMainThread } = require('node:worker_threads');
if (!isMainThread) {
  appendFileSync(process.env.CRASH_LOG_PATH, '1\\n');
  throw new Error('simulated multi-worker startup failure');
}
`)
      await writeFile(runnerPath, `
import { createHash } from 'node:crypto';
import { createRSA, encryptChecksumV3, encryptChecksumV4 } from ${JSON.stringify(cryptoPath)};
import { createRsaV4Signer, signChecksumsBatch } from ${JSON.stringify(poolPath)};

const { privateKey } = createRSA();
const digests = Array.from({ length: 80 }, (_, i) => createHash('sha256').update('entry-' + i).digest('hex'));
const v3 = await signChecksumsBatch('v3', digests, privateKey, { threshold: 1, maxWorkers: 4 });
for (let i = 0; i < digests.length; i++) {
  if (v3[i] !== encryptChecksumV3(digests[i], privateKey))
    throw new Error('V3 fallback mismatch at ' + i);
}

const signer = createRsaV4Signer(privateKey, digests.length, { threshold: 1, maxWorkers: 4 });
try {
  const v4 = await Promise.all(digests.map(d => signer.sign(d, d)));
  for (let i = 0; i < digests.length; i++) {
    if (v4[i] !== encryptChecksumV4(digests[i], digests[i], privateKey))
      throw new Error('V4 fallback mismatch at ' + i);
  }
}
finally {
  await signer.close();
}
// Allow any late worker teardown error events to fire before exiting.
await new Promise(resolve => setTimeout(resolve, 100));
console.log('FALLBACK_OK');
`)
      const build = await Bun.build({
        entrypoints: [runnerPath],
        target: 'node',
        format: 'esm',
        outdir: root,
        naming: 'run-fallback.mjs',
      })
      expect(build.success).toBe(true)

      const run = spawnSync('node', ['--require', preloadPath, join(root, 'run-fallback.mjs')], {
        encoding: 'utf-8',
        env: { ...env, CRASH_LOG_PATH: crashLogPath },
      })
      expect(run.stderr).toBe('')
      expect(run.status).toBe(0)
      expect(run.stdout).toContain('FALLBACK_OK')
      const crashes = (await readFile(crashLogPath, 'utf-8')).trim().split('\n').filter(Boolean)
      expect(crashes.length).toBeGreaterThanOrEqual(4)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
