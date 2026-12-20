import { afterEach, describe, expect, it } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { credentialsSaved } from '../src/build/prescan/checks/credentials'
import { profileTypeVsMode } from '../src/build/prescan/checks/ios-profiles'
import { resolveCredentialLayers } from '../src/build/credentials-source'
import {
  computeExpiryStatus,
  loadFreeIosInstalls,
  missingHelperErrorMessage,
  platformHelperPackageName,
  recordFreeIosInstall,
  redactPassword,
  resolveIosResignHelperPath,
  runHelperDevices,
  runHelperInstall,
  runHelperResign,
  stripUnsignedIosSigningKeys,
} from '../src/build/ios-resign-helper'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeMockHelper(dir: string, scriptBody: string): string {
  const helperPath = join(dir, 'mock-capgo-ios-resign.mjs')
  writeFileSync(helperPath, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 })
  chmodSync(helperPath, 0o755)
  return helperPath
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('ios-resign-helper', () => {
  it('maps supported platforms to optional helper package names', () => {
    expect(platformHelperPackageName('darwin', 'arm64')).toBe('@capgo/cli-ios-resign-darwin-arm64')
    expect(platformHelperPackageName('darwin', 'x64')).toBe('@capgo/cli-ios-resign-darwin-x64')
    expect(platformHelperPackageName('linux', 'x64')).toBe('@capgo/cli-ios-resign-linux-x64')
    expect(platformHelperPackageName('linux', 'arm64')).toBe('@capgo/cli-ios-resign-linux-arm64')
    expect(platformHelperPackageName('win32', 'x64')).toBe('@capgo/cli-ios-resign-win32-x64')
    expect(platformHelperPackageName('freebsd', 'x64')).toBeNull()
    expect(missingHelperErrorMessage()).toContain('capgo-ios-resign')
  })

  it('resolves helper binary from explicit env override', () => {
    const dir = makeTempDir('capgo-helper-resolve-')
    const bin = writeMockHelper(dir, 'console.log(JSON.stringify({ ok: true, version: "0.1.0", protocolVersion: 1 }))')
    expect(resolveIosResignHelperPath({ envPath: bin })).toBe(bin)
  })

  it('discovers globally installed helper package from global node_modules and PATH (npx compatibility)', () => {
    const globalRoot = makeTempDir('capgo-helper-global-')
    const pkgDir = join(globalRoot, '@capgo', 'cli-ios-resign-linux-x64')
    const binDir = join(pkgDir, 'bin')
    mkdirSync(binDir, { recursive: true })
    const binPath = join(binDir, 'capgo-ios-resign')
    writeFileSync(binPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    expect(resolveIosResignHelperPath({
      platform: 'linux',
      arch: 'x64',
      cwd: globalRoot,
      globalNodeModulesDirs: [globalRoot],
      pathEnv: '',
      skipGlobalNpmLookup: true,
    })).toBe(binPath)

    // Also discovers native binary placed directly on PATH (e.g. npm bin symlink or cargo install).
    const pathBinDir = makeTempDir('capgo-helper-path-')
    const pathBin = join(pathBinDir, 'capgo-ios-resign')
    writeFileSync(pathBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    expect(resolveIosResignHelperPath({
      platform: 'linux',
      arch: 'x64',
      cwd: globalRoot,
      globalNodeModulesDirs: [],
      pathEnv: pathBinDir,
      skipGlobalNpmLookup: true,
    })).toBe(pathBin)

    // Also discovers project-local helper package via cwd when invoked from an isolated npx cache.
    const projectDir = makeTempDir('capgo-helper-cwd-')
    const localPkgDir = join(projectDir, 'node_modules', '@capgo', 'cli-ios-resign-win32-x64')
    mkdirSync(join(localPkgDir, 'bin'), { recursive: true })
    writeFileSync(join(localPkgDir, 'package.json'), JSON.stringify({ name: '@capgo/cli-ios-resign-win32-x64', version: '0.1.0' }))
    const winBin = join(localPkgDir, 'bin', 'capgo-ios-resign.exe')
    writeFileSync(winBin, 'MZ')
    expect(resolveIosResignHelperPath({
      platform: 'win32',
      arch: 'x64',
      cwd: projectDir,
      globalNodeModulesDirs: [],
      pathEnv: '',
      skipGlobalNpmLookup: true,
    })).toBe(winBin)
  })

  it('lists USB and Wi-Fi devices via JSON protocol', async () => {
    const dir = makeTempDir('capgo-helper-devices-')
    const bin = writeMockHelper(dir, `
      console.log(JSON.stringify({
        ok: true,
        devices: [
          { udid: '00008140-0000000000000001', name: 'Demo iPhone', productType: 'iPhone17,1', iosVersion: '18.2', connection: 'usb', deviceId: 1 },
          { udid: '00008140-0000000000000002', name: 'QA iPad', productType: 'iPad14,1', iosVersion: '18.2', connection: 'network', deviceId: 2 }
        ]
      }))
    `)
    const result = await runHelperDevices(bin)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.devices).toHaveLength(2)
      expect(result.devices[0]?.connection).toBe('usb')
      expect(result.devices[1]?.connection).toBe('network')
    }
  })

  it('delivers password strictly over stdin, handles interactive 2FA, and streams progress', async () => {
    const dir = makeTempDir('capgo-helper-install-')
    const secret = 'VerySecretApplePass!99'
    const bin = writeMockHelper(dir, `
      import { createInterface } from 'node:readline'
      const args = process.argv.slice(2)
      if (args.join(' ').includes(${JSON.stringify(secret)})) {
        console.log(JSON.stringify({ ok: false, errorCode: 'LEAKED_ARGV', message: 'password found in argv' }))
        process.exit(1)
      }
      if (process.env.CAPGO_APPLE_ID_PASSWORD) {
        console.log(JSON.stringify({ ok: false, errorCode: 'LEAKED_ENV', message: 'password found in env' }))
        process.exit(1)
      }
      const rl = createInterface({ input: process.stdin })
      let step = 0
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (step === 0) {
          step = 1
          if (msg.type !== 'credentials' || msg.password !== ${JSON.stringify(secret)}) {
            console.log(JSON.stringify({ ok: false, errorCode: 'BAD_STDIN', message: 'unexpected credentials payload' }))
            process.exit(1)
          }
          console.log(JSON.stringify({ type: 'progress', stage: 'auth', percent: 10, message: 'Authenticating' }))
          console.log(JSON.stringify({ type: 'two_factor_required', sms: false, unknown: false, numbers: [] }))
        } else if (step === 1) {
          step = 2
          if (msg.type !== 'two_factor_response' || msg.action !== 'submit' || msg.code !== '482910') {
            console.log(JSON.stringify({ ok: false, errorCode: 'BAD_2FA', message: 'unexpected 2FA payload' }))
            process.exit(1)
          }
          console.log(JSON.stringify({ type: 'progress', stage: 'installing', percent: 95, message: 'Installing' }))
          console.log(JSON.stringify({
            ok: true,
            bundleId: 'com.example.demo',
            signedBundleId: 'com.example.demo.TEAM123',
            appName: 'Demo App',
            teamId: 'TEAM123',
            teamName: 'Personal Team',
            deviceUdid: '00008140-0000000000000001',
            deviceName: 'Demo iPhone',
            connection: 'network',
            expiresAt: '2026-12-16T00:00:00Z'
          }))
          rl.close()
        }
      })
    `)

    const progressStages: string[] = []
    let prompted = false
    const result = await runHelperInstall(
      bin,
      {
        ipaPath: '/tmp/demo.ipa',
        appleId: 'developer@example.com',
        password: secret,
        udid: '00008140-0000000000000001',
        revokeOldestCert: true,
      },
      {
        onProgress: ev => progressStages.push(`${ev.stage}:${ev.percent}`),
        onTwoFactor: async () => {
          prompted = true
          return { action: 'submit', code: '482910' }
        },
      },
    )

    expect(prompted).toBe(true)
    expect(progressStages).toEqual(['auth:10', 'installing:95'])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.signedBundleId).toBe('com.example.demo.TEAM123')
      expect(result.connection).toBe('network')
    }
  })

  it('redacts passwords if a helper error echoes them', async () => {
    const dir = makeTempDir('capgo-helper-redact-')
    const secret = 'SuperSecretPassword42'
    const bin = writeMockHelper(dir, `
      console.log(JSON.stringify({ ok: false, errorCode: 'APPLE_AUTH_FAILED', message: 'Rejected ' + ${JSON.stringify(secret)} }))
      process.exit(1)
    `)
    const result = await runHelperResign(bin, {
      ipaPath: '/tmp/in.ipa',
      outputPath: '/tmp/out.ipa',
      appleId: 'developer@example.com',
      password: secret,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).not.toContain(secret)
      expect(result.message).toContain('[REDACTED]')
    }
    expect(redactPassword(`pw=${secret}`, secret)).toBe('pw=[REDACTED]')
  })

  it('persists non-secret 7-day refresh metadata with 0600 permissions and computes expiry', () => {
    const dir = makeTempDir('capgo-free-installs-')
    const registryPath = join(dir, 'ios-free-installs.json')

    recordFreeIosInstall({
      bundleId: 'com.example.demo',
      signedBundleId: 'com.example.demo.TEAM1',
      appName: 'Demo',
      ipaPath: '/tmp/demo.ipa',
      deviceUdid: 'UDID-1',
      deviceName: 'Demo iPhone',
      appleId: 'dev@example.com',
      teamId: 'TEAM1',
      installedAt: '2026-12-01T00:00:00.000Z',
      expiresAt: '2026-12-08T00:00:00.000Z',
    }, registryPath)

    // Re-recording the same (bundleId, deviceUdid) replaces the older entry cleanly.
    recordFreeIosInstall({
      bundleId: 'com.example.demo',
      signedBundleId: 'com.example.demo.TEAM1',
      appName: 'Demo',
      ipaPath: '/tmp/demo-v2.ipa',
      deviceUdid: 'UDID-1',
      deviceName: 'Demo iPhone',
      appleId: 'dev@example.com',
      teamId: 'TEAM1',
      installedAt: '2026-12-09T00:00:00.000Z',
      expiresAt: '2026-12-16T00:00:00.000Z',
    }, registryPath)

    const loaded = loadFreeIosInstalls(registryPath)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]?.ipaPath).toBe('/tmp/demo-v2.ipa')

    if (process.platform !== 'win32') {
      const mode = statSync(registryPath).mode & 0o777
      expect(mode).toBe(0o600)
    }

    const now = Date.parse('2026-12-10T00:00:00.000Z')
    expect(computeExpiryStatus('2026-12-09T00:00:00.000Z', now).expired).toBe(true)
    expect(computeExpiryStatus('2026-12-11T00:00:00.000Z', now)).toMatchObject({ expired: false, expiringSoon: true })
    expect(computeExpiryStatus('2026-12-16T00:00:00.000Z', now)).toMatchObject({ expired: false, expiringSoon: false })
  })

  it('skips signing prescan checks when iOS distributionMode is unsigned', () => {
    const unsignedCtx = {
      appId: 'com.example.demo',
      platform: 'ios' as const,
      hostPlatform: 'darwin' as const,
      projectDir: '/tmp',
      distributionMode: 'unsigned' as const,
      credentials: {},
    }
    expect(credentialsSaved.appliesTo?.(unsignedCtx)).toBe(false)
    expect(profileTypeVsMode.appliesTo?.(unsignedCtx)).toBe(false)

    const signedCtx = { ...unsignedCtx, distributionMode: 'app_store' as const }
    expect(credentialsSaved.appliesTo?.(signedCtx)).toBe(true)
  })

  it('preserves saved non-signing iOS options while stripping signing keys for unsigned builds', () => {
    const resolved = resolveCredentialLayers({
      platform: 'ios',
      mode: 'local',
      cli: { CAPGO_IOS_DISTRIBUTION: 'unsigned' },
      env: {},
      saved: {
        IOS_SCHEME: 'CustomScheme',
        IOS_TARGET: 'CustomTarget',
        CAPGO_IOS_XCODE_VERSION: '26.2',
        BUILD_OUTPUT_RETENTION_SECONDS: '7200',
        BUILD_CERTIFICATE_BASE64: 'fake-cert',
        P12_PASSWORD: 'secret',
        CAPGO_IOS_PROVISIONING_MAP: '{"com.example.demo":"fake-profile"}',
        APPLE_KEY_ID: 'KEY123',
        APPLE_ISSUER_ID: 'issuer-uuid',
        APPLE_KEY_CONTENT: 'fake-key',
      },
      storedKeys: null,
    })

    stripUnsignedIosSigningKeys(resolved.credentials, resolved.sources)

    expect(resolved.credentials.CAPGO_IOS_DISTRIBUTION).toBe('unsigned')
    expect(resolved.credentials.IOS_SCHEME).toBe('CustomScheme')
    expect(resolved.credentials.IOS_TARGET).toBe('CustomTarget')
    expect(resolved.credentials.CAPGO_IOS_XCODE_VERSION).toBe('26.2')
    expect(resolved.credentials.BUILD_OUTPUT_RETENTION_SECONDS).toBe('7200')
    expect(resolved.credentials.BUILD_CERTIFICATE_BASE64).toBeUndefined()
    expect(resolved.credentials.P12_PASSWORD).toBeUndefined()
    expect(resolved.credentials.CAPGO_IOS_PROVISIONING_MAP).toBeUndefined()
    expect(resolved.credentials.APPLE_KEY_ID).toBeUndefined()
    expect(resolved.sources.BUILD_CERTIFICATE_BASE64).toBeUndefined()
    expect(resolved.sources.IOS_SCHEME).toBe('local-file')
  })
})
