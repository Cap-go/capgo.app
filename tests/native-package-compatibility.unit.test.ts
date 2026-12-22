import { describe, expect, it, vi } from 'vitest'
import { getCompatibilityDetails } from '../cli/src/utils.ts'
import { isCompatible } from '../src/services/nativePackageCompatibility.ts'
import { compareNativePackages } from '../supabase/functions/_backend/utils/bundle_compatibility.ts'

vi.mock('~/services/console', () => ({ useConsole: vi.fn() }))

const a = `v1:${'a'.repeat(64)}`
const b = `v1:${'b'.repeat(64)}`

describe('native fingerprint compatibility', () => {
  it.concurrent.each([
    { label: 'same native code', local: a, remote: a, compatible: true },
    { label: 'different native code', local: a, remote: b, compatible: false },
    { label: 'bundle from an older CLI', local: a, remote: undefined, compatible: false },
    { label: 'no fingerprint', local: undefined, remote: undefined, compatible: false },
    { label: 'invalid fingerprint', local: 'x', remote: 'x', compatible: false },
  ])('gives the same answer in the CLI, API and console: $label', ({ local, remote, compatible }) => {
    const entry = { name: 'a', localVersion: '1.1.0', remoteVersion: '1.0.0', localNativeFingerprint: local, remoteNativeFingerprint: remote }

    expect(getCompatibilityDetails(entry).compatible).toBe(compatible)
    expect(isCompatible(entry)).toBe(compatible)
    expect(compareNativePackages(
      [{ name: 'a', version: '1.1.0', native_fingerprint: local }],
      [{ name: 'a', version: '1.0.0', native_fingerprint: remote }],
    )[0].compatible).toBe(compatible)
  })
})

describe('version range compatibility', () => {
  it.concurrent.each([
    { label: 'exact match', local: '1.2.3', remote: '1.2.3', compatible: true },
    { label: 'exact mismatch', local: '1.2.4', remote: '1.2.3', compatible: false },
    { label: 'compatible range (local range)', local: '^1.2.0', remote: '1.2.5', compatible: true },
    { label: 'compatible range (remote range)', local: '1.2.5', remote: '^1.2.0', compatible: true },
    { label: 'disjoint ranges', local: '^2.0.0', remote: '^1.2.0', compatible: false },
    { label: 'invalid semver', local: 'not-a-semver', remote: '1.0.0', compatible: false },
  ])('gives the same answer in the CLI, API and console: $label', ({ local, remote, compatible }) => {
    const entry = { name: 'a', localVersion: local, remoteVersion: remote }

    expect(getCompatibilityDetails(entry).compatible).toBe(compatible)
    expect(isCompatible(entry)).toBe(compatible)
    expect(compareNativePackages(
      [{ name: 'a', version: local }],
      [{ name: 'a', version: remote }],
    )[0].compatible).toBe(compatible)
  })
})
