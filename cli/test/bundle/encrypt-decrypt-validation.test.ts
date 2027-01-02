import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { decryptZipInternal } from '../../src/bundle/decrypt'
import { encryptZipInternal } from '../../src/bundle/encrypt'
import { requireIvSessionKey } from '../../src/bundle/validate-inputs'
import { CliUserError } from '../../src/shared/cli-user-error'

describe('bundle encrypt input validation', () => {
  it('throws CliUserError when checksum format is invalid', async () => {
    await expect(encryptZipInternal('./missing.zip', 'not-a-checksum', {}, true)).rejects.toBeInstanceOf(CliUserError)
    await expect(encryptZipInternal('./missing.zip', 'not-a-checksum', {}, true)).rejects.toThrow(/checksum format/i)
  })
})

describe('bundle decrypt input validation', () => {
  it('throws CliUserError when ivSessionKey is not in IV:SESSION format', async () => {
    await expect(decryptZipInternal('./missing.zip', 'checksum-only', {}, true)).rejects.toBeInstanceOf(CliUserError)
    await expect(decryptZipInternal('./missing.zip', 'checksum-only', {}, true)).rejects.toThrow(/ivSessionKey format/i)
  })

  it('throws CliUserError when ivSessionKey IV is valid Base64 but not 16 bytes', () => {
    const shortIv = Buffer.from('short').toString('base64')
    const sessionKey = Buffer.from('encrypted-session-key').toString('base64')
    expect(() => requireIvSessionKey(`${shortIv}:${sessionKey}`)).toThrow(CliUserError)
    expect(() => requireIvSessionKey(`${shortIv}:${sessionKey}`)).toThrow(/16 bytes/i)
  })
})
