import { tryParse } from '@std/semver'
import { describe, expect, it, vi } from 'vitest'
import { isValidNativeBuild } from '../backend/functions/_backend/plugin_runtime/utils/nativeBuild.ts'
import { fixSemver } from '../backend/functions/_backend/plugin_runtime/utils/utils.ts'

vi.mock('@std/semver', { spy: true })

describe('native build validation', () => {
  it('accepts short decimal builds without parsing, including repeated and distinct builds', () => {
    vi.mocked(tryParse).mockClear()
    const builds = ['0', '999999999999999', '0.1', '123.0.456', '12345.6789.1234']
    for (let i = 0; i < 4096; i++) {
      builds.push(`2.${i % 8}.${i % 31 % 8}`, `1.0.${i}`)
    }
    expect(builds.every(isValidNativeBuild)).toBe(true)
    expect(tryParse).not.toHaveBeenCalled()
  })

  it('defers every noncanonical or longer build to the original parser', () => {
    for (const version of [
      '', 'builtin', 'unknown', 'v1.2.3', ' 1.2.3 ', '1.2.3\n', '1.2.3-alpha.1+build', '1.2.3+tag',
      '00', '01.2', '1.02', '1.2.03', '.1', '1.', '1..3', '1.2.3.', '1.2.3.4', '９.2.3', '1.٢.3',
      '1.𝟚.3', '1。2.3', '1.2.3\u00A0', '1.\uD800.3', '1.2.\uDC00',
      '+1', '-1', '1e2', '1/2', '1:2', '1.2.3-01', '9007199254740991', '9007199254740992.0.0',
      '1.2.3+' + 'a'.repeat(4096),
    ]) {
      const normalized = fixSemver(version)
      const expected = Boolean(tryParse(normalized))
      vi.mocked(tryParse).mockClear()
      expect(isValidNativeBuild(version), version).toBe(expected)
      expect(tryParse).toHaveBeenCalledWith(normalized)
    }
  })

  it('matches the parser across combinations of one, two and three components', () => {
    const parts = ['', '0', '1', '09', '10', '99', '001', '12345', '9007199254740992', 'x']
    function compare(version: string) {
      expect(isValidNativeBuild(version), version).toBe(Boolean(tryParse(fixSemver(version))))
    }
    for (const major of parts) {
      compare(major)
      for (const minor of parts) {
        compare(`${major}.${minor}`)
        for (const patch of parts)
          compare(`${major}.${minor}.${patch}`)
      }
    }
  })
})
