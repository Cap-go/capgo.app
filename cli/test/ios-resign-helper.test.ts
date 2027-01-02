import { afterEach, describe, expect, it } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { computeExpiryStatus, loadFreeIosInstalls, recordFreeIosInstall, redactPassword, runHelperInstall, runHelperResign } from '../src/build/ios-resign-helper'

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
})
