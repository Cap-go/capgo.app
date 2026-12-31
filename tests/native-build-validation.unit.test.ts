import { tryParse } from '@std/semver'
import { describe, expect, it, vi } from 'vitest'
import { isValidNativeBuild } from '../backend/functions/_backend/plugin_runtime/utils/nativeBuild.ts'
import { fixSemver } from '../backend/functions/_backend/plugin_runtime/utils/utils.ts'

vi.mock('@std/semver', { spy: true })

describe('native build validation', () => {
  it('agrees with the parser before and after repeated calls', () => {
    for (const version of ['1', '1.2', '1.2.3', 'builtin', 'unknown', ' 1.2.3 ', '1.2.3-alpha.1+build', '1.2.03', '1..3', '9007199254740992.0.0', '1.2.3+' + 'a'.repeat(4096)]) {
      const expected = Boolean(tryParse(fixSemver(version)))
      expect(isValidNativeBuild(version)).toBe(expected)
      expect(isValidNativeBuild(version)).toBe(expected)
    }
  })

  it.each([
    ['42.3.1', true, 1],
    ['42.3.01', false, 2],
    ['42.3.1+tag', true, 2],
    ['123456789.3.1', true, 2],
  ] as const)('only reuses short numeric successes for %s', (version, valid, parses) => {
    vi.mocked(tryParse).mockClear()
    expect(isValidNativeBuild(version)).toBe(valid)
    expect(isValidNativeBuild(version)).toBe(valid)
    expect(tryParse).toHaveBeenCalledTimes(parses)
  })

  it('evicts old builds under churn', () => {
    expect(isValidNativeBuild('43.3.1')).toBe(true)
    for (let i = 0; i < 128; i++)
      expect(isValidNativeBuild(`50.0.${i}`)).toBe(true)
    vi.mocked(tryParse).mockClear()
    expect(isValidNativeBuild('43.3.1')).toBe(true)
    expect(tryParse).toHaveBeenCalledOnce()
  })
})
