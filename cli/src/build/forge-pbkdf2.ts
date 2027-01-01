// src/build/forge-pbkdf2.ts
import { Buffer } from 'node:buffer'
import { pbkdf2Sync } from 'node:crypto'
import forge from 'node-forge'

const NATIVE_PBKDF2_DIGESTS = new Set(['sha1', 'sha256', 'sha384', 'sha512'])

type ForgePbkdf2Fn = (
  password: string,
  salt: string,
  iterations: number,
  keySize: number,
  md?: unknown,
  callback?: unknown,
) => unknown

interface ForgeWithPbkdf2 {
  pbkdf2?: ForgePbkdf2Fn
  pkcs5: {
    pbkdf2: ForgePbkdf2Fn
  }
  options?: {
    usePureJavaScript?: boolean
  }
}

function getNativeDigestAlgorithm(md: unknown): string | null {
  if (typeof md === 'string') {
    const algo = md.toLowerCase()
    return NATIVE_PBKDF2_DIGESTS.has(algo) ? algo : null
  }
  if (typeof md === 'object' && md !== null && 'algorithm' in md) {
    const raw = (md as { algorithm?: unknown }).algorithm
    if (typeof raw === 'string') {
      const algo = raw.toLowerCase()
      return NATIVE_PBKDF2_DIGESTS.has(algo) ? algo : null
    }
  }
  return null
}

function isLatin1String(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0xFF)
      return false
  }
  return true
}

function createNativeAwarePbkdf2(original: ForgePbkdf2Fn): ForgePbkdf2Fn {
  const forgeRuntime = forge as unknown as ForgeWithPbkdf2
  return function nativeAwarePbkdf2(
    password: string,
    salt: string,
    iterations: number,
    keySize: number,
    md?: unknown,
    callback?: unknown,
  ): unknown {
    // `node-forge/lib/pbe.js` passes a MessageDigest object to `forge.pkcs5.pbkdf2`,
    // which triggers `typeof md !== 'object'` in `node-forge/lib/pbkdf2.js` and
    // silently bypasses `crypto.pbkdf2Sync` for a pure-JS loop. Delegate standard
    // synchronous digests directly to Node's native implementation for byte-safe
    // Latin-1 strings (matching `node-forge`'s `binary` encoding; non-Latin-1
    // strings above U+00FF fall back to `original` to preserve UTF-8 parity).
    if (
      !forgeRuntime.options?.usePureJavaScript
      && typeof callback === 'undefined'
      && typeof md !== 'function'
      && typeof password === 'string'
      && typeof salt === 'string'
      && isLatin1String(password)
      && isLatin1String(salt)
      && typeof iterations === 'number'
      && Number.isInteger(iterations)
      && iterations > 0
      && typeof keySize === 'number'
      && Number.isInteger(keySize)
      && keySize >= 0
    ) {
      const algorithm = md === undefined || md === null ? 'sha1' : getNativeDigestAlgorithm(md)
      if (algorithm) {
        return pbkdf2Sync(
          Buffer.from(password, 'binary'),
          Buffer.from(salt, 'binary'),
          iterations,
          keySize,
          algorithm,
        ).toString('binary')
      }
    }
    return original(password, salt, iterations, keySize, md, callback)
  }
}

let activeDepth = 0
let savedPkcs5Pbkdf2: ForgePbkdf2Fn | undefined
let savedForgePbkdf2: ForgePbkdf2Fn | undefined

/**
 * Run `fn` with `node-forge`'s synchronous PBKDF2 accelerated via `node:crypto.pbkdf2Sync`
 * for standard SHA-1 / SHA-256 / SHA-384 / SHA-512 digests (including `MessageDigest`
 * instances passed by `node-forge/lib/pbe.js`). Falls back to the original implementation
 * for unsupported digests, async callbacks, or `forge.options.usePureJavaScript`.
 */
export function withNativeForgePbkdf2<T>(fn: () => T): T {
  const forgeRuntime = forge as unknown as ForgeWithPbkdf2
  if (activeDepth === 0) {
    savedPkcs5Pbkdf2 = forgeRuntime.pkcs5.pbkdf2
    savedForgePbkdf2 = forgeRuntime.pbkdf2
    const wrapped = createNativeAwarePbkdf2(savedPkcs5Pbkdf2)
    forgeRuntime.pkcs5.pbkdf2 = wrapped
    if (savedForgePbkdf2 !== undefined)
      forgeRuntime.pbkdf2 = wrapped
  }
  activeDepth += 1
  try {
    return fn()
  }
  finally {
    activeDepth -= 1
    if (activeDepth === 0) {
      if (savedPkcs5Pbkdf2 !== undefined)
        forgeRuntime.pkcs5.pbkdf2 = savedPkcs5Pbkdf2
      if (savedForgePbkdf2 !== undefined)
        forgeRuntime.pbkdf2 = savedForgePbkdf2
      savedPkcs5Pbkdf2 = undefined
      savedForgePbkdf2 = undefined
    }
  }
}
