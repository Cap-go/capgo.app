import type { KeyObject } from 'node:crypto'
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'

export function manifestSigningKey(pin: unknown, keyFile: string | undefined, webDir: string) {
  if (pin == null || pin === '')
    return
  if (!keyFile)
    throw new Error('Set CAPGO_ML_DSA_KEY_FILE to the ML-DSA-65 private PEM outside the web directory')
  const file = realpathSync(keyFile)
  const location = relative(realpathSync(webDir), file)
  if (!isAbsolute(location) && !location.startsWith(`..${sep}`))
    throw new Error('Keep the ML-DSA-65 private key outside the web directory')
  const pem = readFileSync(file)
  let key: KeyObject
  let publicKey: string
  try {
    key = createPrivateKey(pem)
    publicKey = key.asymmetricKeyType === 'ml-dsa-65' ? createPublicKey(key).export({ format: 'raw-public' }).toString('base64') : ''
  }
  catch {
    throw new Error('Cannot load the ML-DSA-65 signing key. Use Node 26 or Node 24.15+ on the 24.x line and an unencrypted ML-DSA-65 private PEM.')
  }
  if (!publicKey || publicKey !== pin)
    throw new Error('ML-DSA-65 private key does not match manifestPublicKey')
  return key
}

function digest(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

// Fixed-width lowercase hex pairs bind each exact UTF-8 path to its wire hash.
// Sorting the leaves preserves duplicates and tolerates database reordering.
export function manifestChecksum(version: string, entries: readonly { file_name: string, file_hash: string }[], privateKey?: string, manifestKey?: KeyObject) {
  const leaves = entries.map(entry => digest(entry.file_name) + digest(entry.file_hash)).sort()
  const message = 'capgo-manifest-v1\n' + digest(version) + leaves.join('')
  const legacy = privateKey
    ? sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64')
    : digest(message)
  if (!manifestKey)
    return legacy
  const signature = sign(null, Buffer.from(message), manifestKey)
  return `mldsa65:${legacy}:${signature.toString('base64')}`
}
