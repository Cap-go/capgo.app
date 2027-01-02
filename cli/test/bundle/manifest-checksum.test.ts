import { expect, test } from 'bun:test'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manifestChecksum, manifestSigningKey } from '../../src/bundle/manifest-checksum'

const entries = [{ file_name: 'é/a.js', file_hash: 'abc' }, { file_name: 'index.html', file_hash: 'def' }]

test('manifest checksum binds the version and each path/hash pair independent of row order', () => {
  const checksum = manifestChecksum('1.2.3', entries)
  expect(checksum).toBe('14e626e3afa798346fbdb0d303f51e301e1a2ad167fda6be3bbcdbd5998962e1')
  expect(manifestChecksum('1.2.3', [...entries].reverse())).toBe(checksum)
  expect(manifestChecksum('1.2.4', entries)).not.toBe(checksum)
  expect(manifestChecksum('1.2.3', entries.slice(1))).not.toBe(checksum)
  expect(manifestChecksum('1.2.3', [...entries, ...entries])).not.toBe(checksum)
  expect(manifestChecksum('1.2.3', entries.map(entry => ({ ...entry, file_name: 'other' })))).not.toBe(checksum)
  expect(manifestChecksum('1.2.3', entries.map(entry => ({ ...entry, file_hash: 'changed' })))).not.toBe(checksum)
})

test('the uploader signs with the configured RSA key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const signature = manifestChecksum('1.2.3', entries, privateKey.export({ type: 'pkcs1', format: 'pem' }).toString())
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const message = 'capgo-manifest-v1\n' + hash('1.2.3') + entries.map(e => hash(e.file_name) + hash(e.file_hash)).sort().join('')
  expect(verify('RSA-SHA256', Buffer.from(message), publicKey, Buffer.from(signature, 'base64'))).toBe(true)
})

test('ML-DSA-65 pins the signer and binds the same message as the legacy checksum', () => {
  const dir = mkdtempSync(join(tmpdir(), 'capgo-mldsa-'))
  try {
    const file = join(dir, 'signing.pem')
    const { privateKey, publicKey } = generateKeyPairSync('ml-dsa-65')
    const pin = publicKey.export({ format: 'raw-public' }).toString('base64')
    writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
    expect(() => manifestSigningKey(pin, undefined, '.')).toThrow()
    expect(() => manifestSigningKey('other', file, '.')).toThrow()
    expect(() => manifestSigningKey(pin, file, dir)).toThrow()
    const signer = manifestSigningKey(pin, file, '.')
    writeFileSync(file, 'invalid PEM')
    expect(() => manifestSigningKey(pin, file, '.')).toThrow('Node 26')
    const [format, legacy, signature] = manifestChecksum('1.2.3', entries, undefined, signer).split(':')
    expect(format).toBe('mldsa65')
    expect(legacy).toBe(manifestChecksum('1.2.3', entries))
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    const message = 'capgo-manifest-v1\n' + hash('1.2.3') + entries.map(e => hash(e.file_name) + hash(e.file_hash)).sort().join('')
    expect(signature).toHaveLength(4412)
    expect(verify(null, Buffer.from(message), publicKey, Buffer.from(signature!, 'base64'))).toBe(true)
    expect(verify(null, Buffer.from(message + 'x'), publicKey, Buffer.from(signature!, 'base64'))).toBe(false)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
