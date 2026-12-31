#!/usr/bin/env node
// Offline packers: `bundle zip --for-upload [--delta-pack]` and `build zip`.
// They must produce upload-ready artifacts for bundles and builds
// without an API key and without any network call.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { spyOn } from 'bun:test'
import { log } from '@clack/prompts'
import AdmZip from 'adm-zip'
import * as versions from '../src/utils/latest-version.ts'

process.env.CAPGO_DISABLE_TELEMETRY = 'true'
process.env.CAPGO_TOKEN = ''
// Any network call is a failure for an offline packer.
const realFetch = globalThis.fetch
let fetchCalls = 0
globalThis.fetch = async (...args) => {
  fetchCalls++
  throw new Error(`unexpected network call: ${String(args[0])}`)
}

const { createRSA, decryptChecksumV3, decryptChecksumV4, decryptSource } = await import('../src/api/crypto.ts')
const { getChecksum } = await import('../src/checksum.ts')
const { zipBundleInternal } = await import('../src/bundle/zip.ts')
const { prepareBundleArtifact } = await import('../src/bundle/upload-artifact.ts')
const { DELTA_PACK_MANIFEST_FILE } = await import('../src/bundle/delta-pack.ts')
const { runWithUploadReporter } = await import('../src/bundle/reporter.ts')
const { zipBuildInternal } = await import('../src/build/zip-command.ts')
const { zipDirectory } = await import('../src/build/request.ts')
const { applyCommandAnalyticsOptOut } = await import('../src/analytics/opt-out.ts')

const quiet = { info() {}, warn() {}, error() {}, success() {}, intro() {}, outro() {}, spinner: () => ({ start() {}, message() {}, stop() {}, error() {} }) }

async function t(name, fn) {
  try {
    await fn()
    process.stdout.write(`✅ ${name}\n`)
  }
  catch (error) {
    process.stderr.write(`❌ ${name}: ${error instanceof Error ? error.stack : String(error)}\n`)
    process.exitCode = 1
  }
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

function writeVideoFixture() {
  const video = randomBytes(4 * 1024 * 1024)
  video.write('ftypisom', 4)
  // Small enough savings for STORE offline, large enough to fit a tighter limit with DEFLATE.
  video.fill(0, 32, 3 * 1024)
  writeFile('dist/intro.mp4', video)
  return video
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function makeWebProject({ updaterVersion = '7.30.0', withKey = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'capgo-offline-bundle-'))
  writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'offline-app',
    version: '1.2.3',
    dependencies: { '@capgo/capacitor-updater': updaterVersion },
  }))
  writeFile(join(root, 'node_modules/@capgo/capacitor-updater/package.json'), JSON.stringify({ name: '@capgo/capacitor-updater', version: updaterVersion }))
  const keys = createRSA()
  writeFile(join(root, 'capacitor.config.json'), JSON.stringify({
    appId: 'com.example.offline',
    appName: 'Offline',
    webDir: 'dist',
    plugins: { CapacitorUpdater: withKey ? { publicKey: keys.publicKey } : {} },
  }))
  if (withKey)
    writeFile(join(root, '.capgo_key_v2'), keys.privateKey)
  writeFile(join(root, 'dist/index.html'), '<html><script src="app.js"></script></html>')
  // > 8 KiB and very compressible: brotli path in the delta upload.
  writeFile(join(root, 'dist/app.js'), `CapacitorUpdater.notifyAppReady();\n${'console.log("capgo");\n'.repeat(2000)}`)
  writeFile(join(root, 'dist/small.txt'), 'tiny file')
  writeFile(join(root, 'dist/empty.txt'), '')
  return { root, keys }
}

async function inDir(dir, fn) {
  const previous = process.cwd()
  process.chdir(dir)
  try {
    return await fn()
  }
  finally {
    process.chdir(previous)
  }
}

await t('offline commands disable telemetry', () => {
  const env = {}
  assert.equal(applyCommandAnalyticsOptOut('bundle zip', {}, env), true)
  assert.equal(env.CAPGO_DISABLE_TELEMETRY, 'true')
  assert.equal(applyCommandAnalyticsOptOut('build zip', {}, {}), true)
  assert.equal(applyCommandAnalyticsOptOut('bundle upload', {}, {}), false)
})

await t('local zip cancels pending npm checks on success and failure and reports a ready notice once', async () => {
  const { root } = makeWebProject()
  const signals = []
  const latest = spyOn(versions, 'getLatestVersion').mockImplementation((_name, signal) => {
    // The request only settles when the command cancels it.
    signals.push(signal)
    return new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }))
  })
  const warning = spyOn(log, 'warn').mockImplementation(() => {})
  try {
    await inDir(root, async () => {
      await zipBundleInternal('', { path: 'dist' })
      assert.equal(signals[0].aborted, true)
      await assert.rejects(zipBundleInternal('', { path: 'missing' }), /does not exist/)
      assert.equal(signals[1].aborted, true)
      assert.equal(warning.mock.calls.length, 0)

      latest.mockResolvedValue('999.0.0')
      await zipBundleInternal('', { path: 'dist' })
      assert.equal(warning.mock.calls.length, 1)
      assert.match(warning.mock.calls[0][0], /Update available for @capgo\/cli/)

      await zipBundleInternal('', { path: 'dist' }, true)
      await zipBundleInternal('', { path: 'dist', json: true })
      await zipBundleInternal('', { path: 'dist', forUpload: true })
      await zipBundleInternal('', { path: 'dist', deltaPack: 'delta.zip' })
      assert.equal(latest.mock.calls.length, 3)
    })
  }
  finally {
    warning.mockRestore()
    latest.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})

await t('legacy bundle zip never encrypts and keeps bundle/filename/checksum', async () => {
  const { root } = makeWebProject({ withKey: true })
  try {
    await inDir(root, async () => {
      const result = await zipBundleInternal('', { path: 'dist', name: 'legacy.zip', json: true }, true)
      assert.equal(result.bundle, '1.2.3')
      assert.equal(result.filename, 'legacy.zip')
      const zip = readFileSync('legacy.zip')
      assert.equal(result.checksum, await getChecksum(zip, 'sha256'))
      assert.equal(result.checksum_algorithm, 'sha256')
      assert.equal(result.app_id, 'com.example.offline')
      assert.equal(result.updater_version, '7.30.0')
      assert.equal(result.size_bytes, zip.byteLength)
      assert.equal(result.session_key, undefined)
      assert.equal(result.encryption_method, undefined)
      // Still a readable zip (not encrypted).
      assert.ok(new AdmZip(zip).getEntry('index.html'))
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('bundle zip --for-upload matches the bundle upload artifact (v2 encryption)', async () => {
  const { root, keys } = makeWebProject({ withKey: true })
  try {
    await inDir(root, async () => {
      const result = await zipBundleInternal('', { path: 'dist', name: 'upload.zip', forUpload: true, key: true }, true)
      assert.equal(result.encryption_method, 'v2')
      assert.ok(result.session_key)
      assert.ok(result.key_id)
      assert.deepEqual(result.native_packages, [])
      const encrypted = readFileSync('upload.zip')
      assert.equal(result.size_bytes, encrypted.byteLength)
      // Decrypts to a plain zip whose sha256 is the signed checksum (V3 for updater 7.30.0).
      const plain = decryptSource(encrypted, result.session_key, keys.publicKey)
      assert.ok(new AdmZip(plain).getEntry('index.html'))
      assert.equal(decryptChecksumV3(result.checksum, keys.publicKey), await getChecksum(plain, 'sha256'))

      // Same helper the online upload calls, same inputs: same algorithm and key id.
      const reference = await runWithUploadReporter(quiet, () => prepareBundleArtifact('dist', { apikey: '', key: true }, keys.publicKey))
      assert.equal(reference.checksumAlgorithm, result.checksum_algorithm)
      assert.equal(reference.keyId, result.key_id)
      assert.equal(reference.encryptionMethod, 'v2')
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('a server limit below the padded STORE size restores DEFLATE before signing', async () => {
  const { root, keys } = makeWebProject({ withKey: true })
  try {
    await inDir(root, async () => {
      const video = writeVideoFixture()
      const prepare = hooks => runWithUploadReporter(quiet, () => prepareBundleArtifact('dist', { key: true }, keys.publicKey, hooks))
      const stored = await prepare()
      const original = decryptSource(stored.zipped, stored.ivSessionKey, keys.publicKey)
      assert.equal(new AdmZip(original).getEntry('intro.mp4').header.method, 0)
      const maxUploadLength = stored.zipped.length - 1
      assert.ok(original.length <= maxUploadLength)
      const packed = await prepare({ maxUploadLength })
      assert.ok(packed.zipped.length <= maxUploadLength)
      const plain = decryptSource(packed.zipped, packed.ivSessionKey, keys.publicKey)
      assert.equal(decryptChecksumV3(packed.checksum, keys.publicKey), sha256(plain))
      const entry = new AdmZip(plain).getEntry('intro.mp4')
      assert.equal(entry.header.method, 8)
      assert.ok(entry.getData().equals(video))
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('bundle zip --for-upload --no-key checksums its own ZIP even when an upload limit changes compression', async () => {
  const { root } = makeWebProject({ withKey: true })
  try {
    await inDir(root, async () => {
      const video = writeVideoFixture()
      const result = await zipBundleInternal('', { path: 'dist', name: 'clear.zip', forUpload: true, key: false }, true)
      assert.equal(result.encryption_method, 'none')
      assert.equal(result.session_key, undefined)
      const offline = readFileSync('clear.zip')
      assert.equal(result.checksum, await getChecksum(offline, 'sha256'))
      assert.equal(new AdmZip(offline).getEntry('intro.mp4').header.method, 0)

      const maxUploadLength = offline.length - 1
      const online = await runWithUploadReporter(quiet, () => prepareBundleArtifact('dist', { key: false }, undefined, { maxUploadLength }))
      assert.ok(online.zipped.length <= maxUploadLength)
      assert.equal(online.checksum, await getChecksum(online.zipped, 'sha256'))
      assert.notEqual(online.checksum, result.checksum)
      const entry = new AdmZip(online.zipped).getEntry('intro.mp4')
      assert.equal(entry.header.method, 8)
      assert.ok(entry.getData().equals(video))
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('bundle zip --delta-pack writes the delta upload entries and bytes', async () => {
  const { root, keys } = makeWebProject({ withKey: true })
  try {
    await inDir(root, async () => {
      const result = await zipBundleInternal('', { path: 'dist', name: 'full.zip', deltaPack: 'delta.zip', key: true }, true)
      assert.equal(result.encryption_method, 'v2')
      assert.equal(result.delta_pack, 'delta.zip')
      // empty.txt is skipped like the online manifest.
      assert.equal(result.delta_pack_entries, 3)
      // updater >= 6.14.4 auto-encrypts delta files; >= 7.30.0 uses hex (V3) signatures.
      assert.deepEqual(result.delta_encryption, { enabled: true })
      assert.equal(result.delta_file_hash_format, 'rsa_v3_hex')

      const pack = new AdmZip(readFileSync('delta.zip'))
      for (const entry of pack.getEntries())
        assert.equal(entry.header.method, 0, `${entry.entryName} must be STORE`)
      const manifest = JSON.parse(pack.readAsText(DELTA_PACK_MANIFEST_FILE))
      assert.equal(manifest.protocol_version, 1)
      assert.equal(manifest.file_hash_format, 'rsa_v3_hex')
      assert.equal(manifest.entries.length, 3)
      const byName = Object.fromEntries(manifest.entries.map(entry => [entry.file_name, entry]))
      assert.equal(byName['app.js.br'].compression, 'brotli')
      assert.equal(byName['small.txt'].compression, 'none')
      for (const entry of manifest.entries) {
        const bytes = pack.getEntry(entry.pack_path).getData()
        assert.equal(bytes.byteLength, entry.uploaded_bytes_size)
        assert.equal(sha256(bytes), entry.uploaded_bytes_sha256)
      }
      // file_hash is the signed sha256 of the original file.
      const smallHash = sha256(readFileSync('dist/small.txt'))
      assert.equal(decryptChecksumV3(byName['small.txt'].file_hash, keys.publicKey), smallHash)
      // Uploaded bytes are encrypted with the bundle session key.
      const smallBytes = pack.getEntry(byName['small.txt'].pack_path).getData()
      assert.equal(decryptSource(smallBytes, result.session_key, keys.publicKey).toString(), 'tiny file')
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const updaterVersion of ['9.0.0', '8.55.0', '5.55.0']) {
  await t(`bundle zip --for-upload signs the encrypted bytes too for updater ${updaterVersion} (V4)`, async () => {
    const { root, keys } = makeWebProject({ withKey: true, updaterVersion })
    try {
      await inDir(root, async () => {
        const result = await zipBundleInternal('', { path: 'dist', name: 'upload.zip', forUpload: true, key: true }, true)
        assert.equal(result.encryption_method, 'v2')
        const encrypted = readFileSync('upload.zip')
        const plain = decryptSource(encrypted, result.session_key, keys.publicKey)
        assert.deepEqual(decryptChecksumV4(result.checksum, keys.publicKey), {
          plainSha256Hex: await getChecksum(plain, 'sha256'),
          ciphertextSha256Hex: sha256(encrypted),
        })
      })
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}

await t('bundle zip --delta-pack signs each uploaded file for updater 9 (V4)', async () => {
  const { root, keys } = makeWebProject({ withKey: true, updaterVersion: '9.0.0' })
  try {
    await inDir(root, async () => {
      const result = await zipBundleInternal('', { path: 'dist', name: 'full.zip', deltaPack: 'delta.zip', key: true }, true)
      assert.deepEqual(result.delta_encryption, { enabled: true })
      // Same wire format as V3: hex RSA ciphertext.
      assert.equal(result.delta_file_hash_format, 'rsa_v3_hex')
      const pack = new AdmZip(readFileSync('delta.zip'))
      const manifest = JSON.parse(pack.readAsText(DELTA_PACK_MANIFEST_FILE))
      assert.equal(manifest.entries.length, 3)
      for (const entry of manifest.entries) {
        const bytes = pack.getEntry(entry.pack_path).getData()
        const signed = decryptChecksumV4(entry.file_hash, keys.publicKey)
        assert.ok(signed, `${entry.file_name} must carry a V4 hash`)
        assert.equal(signed.ciphertextSha256Hex, entry.uploaded_bytes_sha256)
        assert.equal(signed.ciphertextSha256Hex, sha256(bytes))
      }
      const small = manifest.entries.find(entry => entry.file_name === 'small.txt')
      assert.equal(decryptChecksumV4(small.file_hash, keys.publicKey).plainSha256Hex, sha256(readFileSync('dist/small.txt')))
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('bundle zip --delta-pack without key uses plain sha256 hashes', async () => {
  const { root } = makeWebProject()
  try {
    await inDir(root, async () => {
      const result = await zipBundleInternal('', { path: 'dist', name: 'full.zip', deltaPack: 'delta.zip', key: true }, true)
      assert.equal(result.encryption_method, 'none')
      assert.equal(result.delta_file_hash_format, 'sha256_hex')
      assert.deepEqual(result.delta_encryption, { enabled: false })
      const manifest = JSON.parse(new AdmZip(readFileSync('delta.zip')).readAsText(DELTA_PACK_MANIFEST_FILE))
      const small = manifest.entries.find(entry => entry.file_name === 'small.txt')
      assert.equal(small.file_hash, sha256(readFileSync('dist/small.txt')))
      assert.equal(small.uploaded_bytes_sha256, small.file_hash)
    })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('build zip writes the same archive as build request and derives build options', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capgo-offline-build-'))
  try {
    writeFile(join(root, 'package.json'), JSON.stringify({ name: 'native-app', version: '2.0.0', dependencies: { '@capacitor/android': '7.0.0' } }))
    writeFile(join(root, 'capacitor.config.json'), JSON.stringify({ appId: 'com.example.native', appName: 'Native', webDir: 'dist' }))
    writeFile(join(root, 'android/app/build.gradle'), 'android { defaultConfig { versionName "1.0.0" } }\n')
    writeFile(join(root, 'android/capacitor.settings.gradle'), '')
    writeFile(join(root, 'node_modules/@capacitor/android/capacitor/build.gradle'), '// core\n')
    writeFile(join(root, 'node_modules/left-pad/index.js'), 'module.exports = 1\n')
    writeFile(join(root, 'src/main.ts'), 'console.log(1)\n')

    const output = join(root, 'out', 'native.zip')
    mkdirSync(dirname(output), { recursive: true })
    const result = await zipBuildInternal(undefined, { platform: 'android', path: root, output }, true)
    assert.equal(result.app_id, 'com.example.native')
    assert.equal(result.platform, 'android')
    assert.equal(result.filename, output)
    const data = readFileSync(output)
    assert.equal(result.size_bytes, data.byteLength)
    assert.equal(result.sha256, sha256(data))
    assert.equal(result.ios_dependency_manager, undefined)
    assert.deepEqual(result.build_options, {
      platform: 'android',
      androidSourceDir: 'android',
      androidAppDir: 'android',
      androidProjectDir: 'android',
    })

    // Same archive contents as the build request path.
    const reference = join(root, 'out', 'reference.zip')
    await zipDirectory(root, reference, 'android', { appId: 'com.example.native', appName: 'Native', webDir: 'dist' })
    const names = zip => new AdmZip(zip).getEntries().map(entry => entry.entryName).sort()
    assert.deepEqual(names(output), names(reference))
    assert.ok(names(output).includes('android/app/build.gradle'))
    assert.ok(!names(output).some(name => name.startsWith('src/') || name.includes('left-pad')))
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await t('offline packers made no network call', () => {
  assert.equal(fetchCalls, 0)
})

globalThis.fetch = realFetch
