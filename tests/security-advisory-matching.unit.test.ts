import { describe, expect, it } from 'vitest'
import type { Advisory } from '../backend/functions/shared/security_advisory.ts'
import { CAPGO_CLI_PACKAGE } from '../backend/functions/_backend/utils/security_advisory_packages.ts'
import { matchAppPackagesToAdvisories, resolveAdvisoryStatus } from '../backend/functions/_backend/utils/security_advisory_matching.ts'
import { parseGhsaAffectedRange, satisfiesGhsaAffectedRange, satisfiesParsedGhsaAffectedRange } from '../backend/functions/_backend/utils/security_advisory_version.ts'
import { parse } from '@std/semver'

const exampleAdvisory: Advisory = {
  id: 'GHSA-example-0001',
  ghsa_id: 'GHSA-example-0001',
  title: 'Example',
  severity: 'high',
  affected: [
    { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
    { package: '@capacitor/core', affected_range: '>= 7.0.0, < 7.2.1', patched_version: '7.2.1' },
    { package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' },
  ],
  fix_steps: 'Upgrade',
  published_at: '2026-01-01T00:00:00.000Z',
  url: 'https://capgo.app/security/',
}

describe('satisfiesGhsaAffectedRange', () => {
  it('treats comma-separated clauses as AND', () => {
    const version = parse('6.14.2')
    expect(satisfiesGhsaAffectedRange(version, '>= 6.0.0, < 6.14.3')).toBe(true)
    expect(satisfiesGhsaAffectedRange(version, '>= 6.0.0, < 6.14.0')).toBe(false)
  })

  it('treats || as OR between intervals', () => {
    const version = parse('6.1.0')
    expect(satisfiesGhsaAffectedRange(version, '>= 7.0.0, < 7.2.1 || >= 6.0.0, < 6.2.0')).toBe(true)
    expect(satisfiesGhsaAffectedRange(version, '>= 7.0.0, < 7.1.0')).toBe(false)
  })

  it('throws on empty or separator-only ranges and ignores empty clause intervals', () => {
    const version = parse('6.1.0')
    expect(() => satisfiesGhsaAffectedRange(version, '')).toThrow('Empty advisory affected range')
    expect(() => satisfiesGhsaAffectedRange(version, '   ||   ')).toThrow('Empty advisory affected range')
    expect(satisfiesGhsaAffectedRange(version, ',')).toBe(false)
    expect(satisfiesGhsaAffectedRange(version, ' , || >= 6.0.0, < 6.2.0')).toBe(true)
  })

  it('handles duplicate intervals and preserves short-circuit semantics on fallible ranges', () => {
    const dupRange = '>= 6.0.0, < 6.2.0 || >= 6.0.0, < 6.2.0'
    const parsedDup = parseGhsaAffectedRange(dupRange)
    expect(satisfiesParsedGhsaAffectedRange(parse('6.1.0'), parsedDup)).toBe(true)
    expect(satisfiesParsedGhsaAffectedRange(parse('6.2.0'), parsedDup)).toBe(false)

    // First interval matches before encountering the malformed second interval
    const partialInvalidOr = '>= 6.0.0, < 6.2.0 || invalid-clause'
    expect(satisfiesGhsaAffectedRange(parse('6.1.0'), partialInvalidOr)).toBe(true)
    expect(() => satisfiesGhsaAffectedRange(parse('7.0.0'), partialInvalidOr)).toThrow()

    // First clause fails before encountering the malformed second clause
    const partialInvalidAnd = '< 6.0.0, invalid-clause'
    expect(satisfiesGhsaAffectedRange(parse('7.0.0'), partialInvalidAnd)).toBe(false)
    expect(() => satisfiesGhsaAffectedRange(parse('5.0.0'), partialInvalidAnd)).toThrow()
  })

  it('evaluates uncached long ranges lazily without parsing trailing branches or clauses', () => {
    const longOrInvalid = `* || ${Array.from({ length: 1000 }, () => 'invalid-clause').join(',')}`
    const parsed = parseGhsaAffectedRange(longOrInvalid)
    expect(parsed.kind).toBe('lazy')

    const start = performance.now()
    for (let i = 0; i < 50; i++)
      expect(resolveAdvisoryStatus('6.1.0', { affected_range: longOrInvalid, patched_version: null })).toBe('affected')
    const elapsedMs = performance.now() - start
    expect(elapsedMs).toBeLessThan(100)

    expect(satisfiesParsedGhsaAffectedRange(parse('6.1.0'), parsed)).toBe(true)
    if (parsed.kind === 'lazy') {
      expect(parsed.intervals).toHaveLength(1)
      expect(parsed.done).toBe(false)
    }

    // Long AND short-circuit stops before parsing trailing invalid clauses
    const longAndInvalid = `< 6.0.0, ${Array.from({ length: 1000 }, () => 'invalid-clause').join(',')}`
    expect(resolveAdvisoryStatus('7.0.0', { affected_range: longAndInvalid, patched_version: '6.0.0' })).toBe('patched')
    expect(resolveAdvisoryStatus('5.0.0', { affected_range: longAndInvalid, patched_version: '6.0.0' })).toBe('unknown')

    // Long separator-only range still throws empty error
    const longEmpty = '   ||   '.repeat(50)
    expect(() => satisfiesGhsaAffectedRange(parse('6.1.0'), longEmpty)).toThrow('Empty advisory affected range')
    expect(resolveAdvisoryStatus('6.1.0', { affected_range: longEmpty, patched_version: null })).toBe('unknown')

    // Long valid range matching a later branch still resolves accurately
    const longValid = `${Array.from({ length: 20 }, (_, i) => `>= ${i}.0.0, < ${i}.1.0`).join(' || ')} || >= 99.0.0, < 99.2.0`
    expect(longValid.length).toBeGreaterThan(256)
    const parsedLongValid = parseGhsaAffectedRange(longValid)
    expect(satisfiesParsedGhsaAffectedRange(parse('99.1.0'), parsedLongValid)).toBe(true)
    expect(satisfiesParsedGhsaAffectedRange(parse('99.3.0'), parsedLongValid)).toBe(false)
  })

  it('handles prerelease semver versions identically to @std/semver', () => {
    expect(satisfiesGhsaAffectedRange(parse('6.1.0-beta.1'), '>= 6.0.0, < 6.2.0')).toBe(false)
    // Comma-separated clauses evaluate independently in @std/semver, so `< 6.2.0` rejects 6.1.0-beta.2
    expect(satisfiesGhsaAffectedRange(parse('6.1.0-beta.2'), '>= 6.1.0-beta.1, < 6.2.0')).toBe(false)
    // Single-clause space-separated comparator set or matching prerelease tuple allows 6.1.0-beta.2
    expect(satisfiesGhsaAffectedRange(parse('6.1.0-beta.2'), '>= 6.1.0-beta.1 < 6.2.0')).toBe(true)
    expect(satisfiesGhsaAffectedRange(parse('6.1.0-beta.2'), '>= 6.1.0-beta.1, <= 6.1.0-beta.3')).toBe(true)
  })
})

describe('resolveAdvisoryStatus', () => {
  it('marks affected versions inside the GHSA range', () => {
    expect(resolveAdvisoryStatus('6.1.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('affected')
    expect(resolveAdvisoryStatus('  v6.1.0  ', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: 'v6.2.0' })).toBe('affected')
  })

  it('marks patched versions at or above the fix', () => {
    expect(resolveAdvisoryStatus('6.2.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('patched')
    expect(resolveAdvisoryStatus('6.3.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('patched')
    expect(resolveAdvisoryStatus('v6.2.0', { affected_range: '>= 6.0.0, <= 6.2.0', patched_version: 'v6.2.0' })).toBe('patched')
  })

  it('stays affected when patched_version is null but still in range', () => {
    expect(resolveAdvisoryStatus('6.1.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: null })).toBe('affected')
  })

  it('never claims safe for unknown versions or invalid patched_version inside range', () => {
    expect(resolveAdvisoryStatus('not-a-version', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('unknown')
    expect(resolveAdvisoryStatus('', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('unknown')
    expect(resolveAdvisoryStatus('6.0.0', { affected_range: '', patched_version: '6.2.0' })).toBe('unknown')
    expect(resolveAdvisoryStatus('6.1.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: 'not-a-semver' })).toBe('unknown')
    // Out of range returns patched even when patched_version is invalid
    expect(resolveAdvisoryStatus('7.0.0', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: 'not-a-semver' })).toBe('patched')
  })

  it('handles prerelease versions consistently against affected_range and patched_version', () => {
    expect(resolveAdvisoryStatus('6.2.0-beta.1', { affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' })).toBe('patched')
    expect(resolveAdvisoryStatus('6.1.0-beta.2', { affected_range: '>= 6.1.0-beta.1 < 6.2.0', patched_version: '6.2.0' })).toBe('affected')
    expect(resolveAdvisoryStatus('6.2.0-beta.2', { affected_range: '>= 6.2.0-beta.1, <= 6.2.0-beta.3', patched_version: '6.2.0-beta.2' })).toBe('patched')
  })
})

describe('matchAppPackagesToAdvisories', () => {
  it('matches each reported package against every affected entry on its major line', () => {
    const packages = new Map([
      ['@capacitor/core', '6.1.0'],
      ['@capgo/cli', '1.9.0'],
    ])
    const items = matchAppPackagesToAdvisories(packages, [exampleAdvisory])
    const coreItems = items.filter(i => i.package === '@capacitor/core')
    expect(coreItems).toHaveLength(2)
    expect(coreItems.find(i => i.affected.patched_version === '6.2.0')?.status).toBe('affected')
    expect(coreItems.find(i => i.affected.patched_version === '7.2.1')?.status).toBe('patched')
    expect(items.find(i => i.package === '@capgo/cli')?.status).toBe('affected')
  })

  it(`marks ${CAPGO_CLI_PACKAGE} unknown when version is missing`, () => {
    const packages = new Map<string, string>([[normalizePackageKey(CAPGO_CLI_PACKAGE), '']])
    const items = matchAppPackagesToAdvisories(packages, [exampleAdvisory])
    expect(items.find(i => i.package === '@capgo/cli')?.status).toBe('unknown')
  })

  it('preserves deterministic sorting by package name then advisory id', () => {
    const advB: Advisory = {
      ...exampleAdvisory,
      id: 'GHSA-0000-0000-0002',
      ghsa_id: 'GHSA-0000-0000-0002',
      affected: [
        { package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' },
        { package: '@capacitor/core', affected_range: '< 7.0.0', patched_version: '7.0.0' },
      ],
    }
    const advA: Advisory = {
      ...exampleAdvisory,
      id: 'GHSA-0000-0000-0001',
      ghsa_id: 'GHSA-0000-0000-0001',
      affected: [
        { package: '@capgo/cli', affected_range: '< 3.0.0', patched_version: '3.0.0' },
        { package: '@capacitor/core', affected_range: '< 8.0.0', patched_version: '8.0.0' },
      ],
    }
    const packages = new Map([
      ['@capacitor/core', '6.1.0'],
      ['@capgo/cli', '1.9.0'],
    ])
    const items = matchAppPackagesToAdvisories(packages, [advB, advA])
    expect(items.map(i => `${i.package}:${i.advisory.id}`)).toEqual([
      '@capacitor/core:GHSA-0000-0000-0001',
      '@capacitor/core:GHSA-0000-0000-0002',
      '@capgo/cli:GHSA-0000-0000-0001',
      '@capgo/cli:GHSA-0000-0000-0002',
    ])
  })

  it('returns empty array when packages or advisories are empty', () => {
    expect(matchAppPackagesToAdvisories(new Map(), [exampleAdvisory])).toEqual([])
    expect(matchAppPackagesToAdvisories(new Map([['@capacitor/core', '6.1.0']]), [])).toEqual([])
  })
})

function normalizePackageKey(name: string) {
  return name.trim().toLowerCase()
}
