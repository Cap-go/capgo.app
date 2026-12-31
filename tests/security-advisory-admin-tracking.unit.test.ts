import { describe, expect, it } from 'vitest'
import type { Advisory } from '../backend/functions/shared/security_advisory.ts'
import type { AdvisoryAdoptionSummary } from '../backend/functions/_backend/utils/security_advisory_admin_tracking.ts'
import {
  flattenPatches,
  summarizeAdoptionForAdvisories,
  summarizeAdoptionForAdvisory,
} from '../backend/functions/_backend/utils/security_advisory_admin_tracking.ts'
import { matchAppPackagesToAdvisories, resolveAdvisoryStatus } from '../backend/functions/_backend/utils/security_advisory_matching.ts'
import { fixtureAdvisoryFeedForTests } from '../backend/functions/_backend/utils/security_advisory_feed.ts'

const advisory = fixtureAdvisoryFeedForTests().advisories[0]!

function referenceSummarizeAdoption(
  targetAdvisory: Advisory,
  perAppPackages: ReadonlyMap<string, ReadonlyMap<string, string>>,
): AdvisoryAdoptionSummary {
  let appsPatched = 0
  let appsVulnerable = 0
  let appsUnknown = 0
  let appsRelevant = 0

  for (const packages of perAppPackages.values()) {
    const matches = matchAppPackagesToAdvisories(packages, [targetAdvisory])
    if (matches.length === 0)
      continue
    appsRelevant++
    if (matches.some(m => m.status === 'affected'))
      appsVulnerable++
    else if (matches.some(m => m.status === 'unknown'))
      appsUnknown++
    else
      appsPatched++
  }

  return {
    apps_patched: appsPatched,
    apps_vulnerable: appsVulnerable,
    apps_unknown: appsUnknown,
    apps_relevant: appsRelevant,
  }
}

function syntheticAdvisory(id: string, affected: Advisory['affected']): Advisory {
  return {
    id,
    ghsa_id: id,
    title: `Synthetic ${id}`,
    severity: 'high',
    affected,
    fix_steps: 'Upgrade',
    published_at: '2026-01-01T00:00:00.000Z',
    url: 'https://capgo.app/security/',
  }
}

describe('admin security updates patch flattening shape', () => {
  it('exposes one row per affected package from the feed', () => {
    const rows = flattenPatches(fixtureAdvisoryFeedForTests().advisories)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]?.ghsa_id).toBe(advisory.ghsa_id)
  })
})

describe('admin security updates adoption summary', () => {
  it('classifies demo app packages against the fixture advisory', () => {
    const packages = new Map<string, string>([
      ['@capacitor/core', '6.1.0'],
      ['@capgo/cli', '1.9.0'],
    ])
    const matches = matchAppPackagesToAdvisories(packages, [advisory as Advisory])
    const hasAffected = matches.some(match => resolveAdvisoryStatus(match.current_version, match.affected) === 'affected')
    expect(hasAffected).toBe(true)
  })

  it('aggregates per-app worst status with affected over unknown over patched', () => {
    const perApp = new Map<string, Map<string, string>>([
      ['com.patched.app', new Map([['@capacitor/core', '7.2.1']])],
      ['com.vulnerable.app', new Map([['@capacitor/core', '6.1.0']])],
      ['com.unrelated.app', new Map([['lodash', '4.0.0']])],
    ])
    const summary = summarizeAdoptionForAdvisory(advisory as Advisory, perApp)
    expect(summary.apps_relevant).toBe(2)
    expect(summary.apps_vulnerable).toBe(1)
    expect(summary.apps_patched).toBe(1)
    expect(summary.apps_unknown).toBe(0)
  })

  it('matches reference parity across single-package, multi-package, duplicate, empty, invalid, and prerelease edge cases', () => {
    const advisories: Advisory[] = [
      // Single-package, single range
      syntheticAdvisory('GHSA-0000-0000-0001', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
      ]),
      // Single-package, multiple major lines + mixed-case duplicate package name
      syntheticAdvisory('GHSA-0000-0000-0002', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
        { package: '@CAPACITOR/CORE', affected_range: '>= 7.0.0, < 7.2.1', patched_version: '7.2.1' },
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
      ]),
      // Single-package with OR intervals and null patched_version
      syntheticAdvisory('GHSA-0000-0000-0003', [
        { package: '@capgo/cli', affected_range: '>= 7.0.0, < 7.2.0 || < 2.0.0', patched_version: null },
      ]),
      // Single-package with empty range (every relevant app becomes unknown)
      syntheticAdvisory('GHSA-0000-0000-0004', [
        { package: '@capacitor/camera', affected_range: '', patched_version: '7.0.0' },
      ]),
      // Single-package with fallible range (first interval valid, second malformed)
      syntheticAdvisory('GHSA-0000-0000-0005', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0 || bad-range', patched_version: '6.2.0' },
      ]),
      // Single-package with invalid patched_version (out-of-range -> patched, in-range -> unknown)
      syntheticAdvisory('GHSA-0000-0000-0006', [
        { package: '@capacitor/filesystem', affected_range: '>= 6.0.0, < 6.2.0', patched_version: 'not-semver' },
      ]),
      // Multi-package advisory (2 packages, multiple entries on first package)
      syntheticAdvisory('GHSA-0000-0000-0007', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
        { package: '@capacitor/core', affected_range: '>= 7.0.0, < 7.2.1', patched_version: '7.2.1' },
        { package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' },
      ]),
      // Multi-package advisory (3 packages, with invalid/empty ranges on one package)
      syntheticAdvisory('GHSA-0000-0000-0008', [
        { package: '@capacitor/core', affected_range: '< 6.2.0', patched_version: '6.2.0' },
        { package: '@capacitor/camera', affected_range: '', patched_version: '7.0.0' },
        { package: '@capacitor/filesystem', affected_range: '>= 6.1.0-beta.1, < 6.2.0', patched_version: '6.2.0' },
      ]),
      // Empty affected array
      syntheticAdvisory('GHSA-0000-0000-0009', []),
      // Unmatched package
      syntheticAdvisory('GHSA-0000-0000-0010', [
        { package: '@capacitor/nonexistent', affected_range: '< 1.0.0', patched_version: '1.0.0' },
      ]),
    ]

    const perApp = new Map<string, Map<string, string>>([
      ['app.1', new Map([['@capacitor/core', '6.1.0'], ['@capgo/cli', '2.0.0']])],
      ['app.2', new Map([['@capacitor/core', '7.2.1'], ['@capgo/cli', '1.9.0']])],
      ['app.3', new Map([['@capacitor/core', '7.2.1'], ['@capgo/cli', '']])],
      ['app.4', new Map([['@capacitor/core', 'not-a-version'], ['@capgo/cli', '1.9.0']])],
      ['app.5', new Map([['@capacitor/core', 'v6.2.0'], ['@capgo/cli', 'v2.0.0'], ['@capacitor/camera', '6.0.0']])],
      ['app.6', new Map([['@capacitor/core', '7.2.1-beta.1'], ['@capacitor/filesystem', '6.1.0-beta.2']])],
      ['app.7', new Map([['@capacitor/filesystem', '6.1.0'], ['@capacitor/camera', '7.0.0']])],
      ['app.8', new Map([['@capacitor/filesystem', '7.0.0']])],
      ['app.9', new Map([['@capgo/cli', '7.1.0']])],
      ['app.10', new Map([['@CAPACITOR/CORE', '6.1.0']])], // unnormalized key in perApp must stay unmatched
      ['app.11', new Map()],
      ['app.12', new Map([['@capacitor/core', '6.0.0'], ['@capacitor/camera', '6.0.0'], ['@capacitor/filesystem', '6.2.0']])],
    ])

    const batchSummaries = summarizeAdoptionForAdvisories(advisories, perApp)
    expect(batchSummaries).toHaveLength(advisories.length)

    for (let i = 0; i < advisories.length; i++) {
      const target = advisories[i]!
      const expected = referenceSummarizeAdoption(target, perApp)
      expect(batchSummaries[i]).toEqual(expected)
      expect(summarizeAdoptionForAdvisory(target, perApp)).toEqual(expected)
    }

    // Empty inputs
    expect(summarizeAdoptionForAdvisories([], perApp)).toEqual([])
    expect(summarizeAdoptionForAdvisories(advisories, new Map())).toEqual(
      advisories.map(() => ({
        apps_patched: 0,
        apps_vulnerable: 0,
        apps_unknown: 0,
        apps_relevant: 0,
      })),
    )
  })

  it('maintains 100% parity across a deterministic 500-app x 12-advisory matrix', () => {
    let seed = 1337
    const next = () => {
      seed = (1664525 * seed + 1013904223) >>> 0
      return seed / 0x100000000
    }

    const pkgs = ['@capacitor/core', '@capgo/cli', '@capacitor/filesystem', '@capacitor/camera', '@capgo/capacitor-updater']
    const vers = ['5.9.0', '6.0.0', '6.1.0', '6.2.0', 'v6.2.0', '7.0.0', '7.1.0', '7.2.1', '7.2.1-beta.1', '1.9.0', '2.0.0', '', 'bad']

    const advisories: Advisory[] = [
      syntheticAdvisory('GHSA-0000-0000-0101', [{ package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' }]),
      syntheticAdvisory('GHSA-0000-0000-0102', [{ package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' }]),
      syntheticAdvisory('GHSA-0000-0000-0103', [{ package: '@capacitor/filesystem', affected_range: '>= 6.0.0, < 6.2.0 || >= 7.0.0, < 7.2.1', patched_version: null }]),
      syntheticAdvisory('GHSA-0000-0000-0104', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
        { package: '@capacitor/core', affected_range: '>= 7.0.0, < 7.2.1', patched_version: '7.2.1' },
      ]),
      syntheticAdvisory('GHSA-0000-0000-0105', [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
        { package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' },
      ]),
      syntheticAdvisory('GHSA-0000-0000-0106', [
        { package: '@capacitor/camera', affected_range: '< 7.0.0', patched_version: '7.0.0' },
        { package: '@capgo/capacitor-updater', affected_range: '>= 6.0.0, < 7.0.0', patched_version: '7.0.0' },
        { package: '@capacitor/filesystem', affected_range: '< 6.1.0', patched_version: '6.1.0' },
      ]),
    ]

    const perApp = new Map<string, Map<string, string>>()
    for (let i = 0; i < 500; i++) {
      const m = new Map<string, string>()
      for (const pkg of pkgs) {
        if (next() < 0.7)
          m.set(pkg, vers[Math.floor(next() * vers.length)]!)
      }
      perApp.set(`com.example.app${i}`, m)
    }

    const batch = summarizeAdoptionForAdvisories(advisories, perApp)
    for (let i = 0; i < advisories.length; i++) {
      const expected = referenceSummarizeAdoption(advisories[i]!, perApp)
      expect(batch[i]).toEqual(expected)
      expect(summarizeAdoptionForAdvisory(advisories[i]!, perApp)).toEqual(expected)
    }
  })
})
