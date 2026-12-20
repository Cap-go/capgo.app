import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chdir, cwd } from 'node:process'
import { createRSA, encryptChecksumV3, encryptChecksumV4, signedChecksumContentKey } from '../../src/api/crypto'
import { runWithUploadReporter } from '../../src/bundle/reporter'
import { resolveDeltaEncryptionSettings } from '../../src/bundle/upload-artifact'
import { getChannelsToAssignByChecksum } from '../../src/bundle/upload-channels'

const quietReporter: UploadReporter = {
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
  intro: () => {},
  outro: () => {},
  spinner: () => ({ start: () => {}, message: () => {}, stop: () => {}, error: () => {} }),
}

const plainHex = 'c5da7c794a1902f24ecc7399dc850f65d334421c8d80715505098cbc3ab97f4f'
const otherPlainHex = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const cipherA = '1111111111111111111111111111111111111111111111111111111111111111'
const cipherB = '2222222222222222222222222222222222222222222222222222222222222222'

describe('duplicate detection for V4 checksums', () => {
  const { privateKey } = createRSA()

  it('treats V4 checksums of the same bundle as the same content', () => {
    // Each upload encrypts with a fresh session key, so the ciphertext digest changes.
    const first = encryptChecksumV4(plainHex, cipherA, privateKey)
    const second = encryptChecksumV4(plainHex, cipherB, privateKey)
    expect(first).not.toBe(second)
    expect(signedChecksumContentKey(first, privateKey)).toBe(signedChecksumContentKey(second, privateKey))
    // V3 checksums are deterministic and still match each other.
    expect(signedChecksumContentKey(encryptChecksumV3(plainHex, privateKey), privateKey))
      .toBe(signedChecksumContentKey(encryptChecksumV3(plainHex, privateKey), privateKey))
  })

  it('does not treat a V3 delivery as current for a V4 upload of the same content', () => {
    // Updater 9 cannot verify the V3 bundle, so the channel must receive the V4 one.
    const current = encryptChecksumV4(plainHex, cipherA, privateKey)
    const remote = new Map<string, string | null>([['production', encryptChecksumV3(plainHex, privateKey)]])
    expect(signedChecksumContentKey(encryptChecksumV3(plainHex, privateKey), privateKey))
      .not
      .toBe(signedChecksumContentKey(current, privateKey))
    expect(getChannelsToAssignByChecksum(['production'], current, remote, checksum => signedChecksumContentKey(checksum, privateKey)))
      .toEqual({ channelsAlreadyCurrent: [], channelsToAssign: ['production'] })
  })

  it('keeps different content and unsigned checksums distinct', () => {
    const signed = encryptChecksumV4(plainHex, cipherA, privateKey)
    expect(signedChecksumContentKey(encryptChecksumV4(otherPlainHex, cipherA, privateKey), privateKey))
      .not
      .toBe(signedChecksumContentKey(signed, privateKey))
    // An unencrypted bundle with the same bytes is not the same delivery as an encrypted one.
    expect(signedChecksumContentKey(plainHex, privateKey)).toBe(plainHex)
    expect(signedChecksumContentKey(plainHex, privateKey)).not.toBe(signedChecksumContentKey(signed, privateKey))
    // Signed with another key: compared as is.
    const foreign = encryptChecksumV4(plainHex, cipherA, createRSA().privateKey)
    expect(signedChecksumContentKey(foreign, privateKey)).toBe(foreign)
  })

  it('skips channels that already serve the same V4 content', () => {
    const current = encryptChecksumV4(plainHex, cipherA, privateKey)
    const remote = new Map<string, string | null>([
      ['production', encryptChecksumV4(plainHex, cipherB, privateKey)],
      ['beta', encryptChecksumV4(otherPlainHex, cipherB, privateKey)],
      ['dev', null],
    ])
    expect(getChannelsToAssignByChecksum(['production', 'beta', 'dev'], current, remote, checksum => signedChecksumContentKey(checksum, privateKey)))
      .toEqual({ channelsAlreadyCurrent: ['production'], channelsToAssign: ['beta', 'dev'] })
    // Without a content key the comparison stays exact.
    expect(getChannelsToAssignByChecksum(['production'], current, remote).channelsToAssign).toEqual(['production'])
  })
})

describe('resolveDeltaEncryptionSettings checksum format', () => {
  const originalCwd = cwd()
  let projectDir = ''

  function installPackage(name: string, version: string) {
    const dir = join(projectDir, 'node_modules', ...name.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }))
  }

  beforeEach(() => {
    projectDir = mkdtempSync(join(tmpdir(), 'capgo-delta-v4-'))
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'delta-v4-fixture',
      version: '1.0.0',
      dependencies: { '@capgo/capacitor-updater': '9.0.0', '@capgo/cordova-updater': '1.0.0' },
    }))
    installPackage('@capgo/capacitor-updater', '9.0.0')
    installPackage('@capgo/cordova-updater', '1.0.0')
    chdir(projectDir)
  })

  afterEach(() => {
    chdir(originalCwd)
    rmSync(projectDir, { recursive: true, force: true })
  })

  it('signs delta files with V4 for @capgo/capacitor-updater 9', async () => {
    const options = { delta: true } as OptionsUpload
    const result = await runWithUploadReporter(quietReporter, () => resolveDeltaEncryptionSettings(options, 'v2'))
    expect(result.checksumSignatureFormat).toBe('v4')
  })

  it('never uses V4 for a Cordova project, even with capacitor-updater 9 installed', async () => {
    const options = { delta: true, mode: 'cordova' } as OptionsUpload
    const result = await runWithUploadReporter(quietReporter, () => resolveDeltaEncryptionSettings(options, 'v2'))
    expect(result.checksumSignatureFormat).toBe('v3')
  })

  it('matches the bundle path for a Cordova project without a Cordova updater', async () => {
    // prepareBundleArtifact finds no Cordova updater and signs V2; the delta files must not use another format.
    rmSync(join(projectDir, 'node_modules', '@capgo', 'cordova-updater'), { recursive: true, force: true })
    writeFileSync(join(projectDir, 'package.json'), JSON.stringify({
      name: 'delta-v4-fixture',
      version: '1.0.0',
      dependencies: { '@capgo/capacitor-updater': '9.0.0' },
    }))
    const options = { delta: true, mode: 'cordova' } as OptionsUpload
    const result = await runWithUploadReporter(quietReporter, () => resolveDeltaEncryptionSettings(options, 'v2'))
    expect(result.checksumSignatureFormat).toBe('v2')
  })
})
