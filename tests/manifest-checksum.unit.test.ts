import { expect, it } from 'vitest'
import { validManifestChecksum } from '../backend/functions/_backend/utils/manifest_limits.ts'

it('accepts legacy checksums and bounds both parts of the ML-DSA-65 envelope', () => {
  const digest = 'a'.repeat(64)
  const rsa = 'B'.repeat(342) + '=='
  const signature = 'C'.repeat(4412)
  for (const legacy of [digest, rsa]) {
    expect(validManifestChecksum(legacy)).toBe(true)
    expect(validManifestChecksum(`mldsa65:${legacy}:${signature}`)).toBe(true)
  }
  for (const invalid of [null, 42, '', 'A'.repeat(2049), `mldsa65::${signature}`, `mldsa65:${digest}:${signature}:`])
    expect(validManifestChecksum(invalid)).toBe(false)
  for (const invalid of [signature.slice(1), signature + 'A', '!'.repeat(4412)])
    expect(validManifestChecksum(`mldsa65:${digest}:${invalid}`)).toBe(false)
})
