import type { SemVer } from '@std/semver'
import type {
  Advisory,
  AdvisoryAffected,
  AdvisoryMatchStatus,
  AppAdvisoryMatch,
} from '../../shared/security_advisory.ts'
import type { ParsedGhsaAffectedRange } from './security_advisory_version.ts'
import { greaterOrEqual, tryParse } from '@std/semver'
import { normalizePackageName } from './security_advisory_packages.ts'
import {
  normalizeVersionString,
  parseGhsaAffectedRange,
  satisfiesParsedGhsaAffectedRange,
} from './security_advisory_version.ts'

const MAX_PARSED_VERSION_CACHE_ENTRIES = 512
const parsedVersionCache = new Map<string, SemVer | null>()

type CompiledPatchedVersion =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'valid', version: SemVer }

export interface CompiledAdvisoryAffected {
  readonly affected: AdvisoryAffected
  readonly pkgKey: string
  readonly parsedRange: ParsedGhsaAffectedRange
  readonly patched: CompiledPatchedVersion
}

interface CompiledAdvisoryPackageGroup {
  readonly pkgKey: string
  readonly entries: readonly CompiledAdvisoryAffected[]
}

interface CompiledAdvisory {
  readonly advisory: Advisory
  readonly packageGroups: readonly CompiledAdvisoryPackageGroup[]
}

function parseNormalizedVersion(rawVersion: string): SemVer | null {
  const cached = parsedVersionCache.get(rawVersion)
  if (cached !== undefined)
    return cached

  const normalized = normalizeVersionString(rawVersion)
  const parsed = normalized ? (tryParse(normalized) ?? null) : null
  if (rawVersion.length <= 128) {
    if (parsedVersionCache.size >= MAX_PARSED_VERSION_CACHE_ENTRIES) {
      const oldestKey = parsedVersionCache.keys().next().value
      if (oldestKey !== undefined)
        parsedVersionCache.delete(oldestKey)
    }
    parsedVersionCache.set(rawVersion, parsed)
  }
  return parsed
}

function compilePatchedVersion(patchedVersion: string | null): CompiledPatchedVersion {
  if (patchedVersion === null)
    return { kind: 'none' }
  const parsed = parseNormalizedVersion(patchedVersion)
  return parsed ? { kind: 'valid', version: parsed } : { kind: 'invalid' }
}

function resolveCompiledAffectedStatusFromSemVer(
  version: SemVer | null,
  entry: Pick<CompiledAdvisoryAffected, 'parsedRange' | 'patched'>,
): AdvisoryMatchStatus {
  if (!version)
    return 'unknown'
  try {
    if (!satisfiesParsedGhsaAffectedRange(version, entry.parsedRange))
      return 'patched'
    if (entry.patched.kind === 'none')
      return 'affected'
    if (entry.patched.kind === 'invalid')
      return 'unknown'
    if (greaterOrEqual(version, entry.patched.version))
      return 'patched'
    return 'affected'
  }
  catch {
    return 'unknown'
  }
}

export function compileAdvisory(advisory: Advisory): CompiledAdvisory {
  const groupsByPkg = new Map<string, CompiledAdvisoryAffected[]>()

  for (const affected of advisory.affected) {
    const pkgKey = normalizePackageName(affected.package)
    const entry: CompiledAdvisoryAffected = {
      affected,
      pkgKey,
      parsedRange: parseGhsaAffectedRange(affected.affected_range),
      patched: compilePatchedVersion(affected.patched_version),
    }
    let group = groupsByPkg.get(pkgKey)
    if (!group) {
      group = []
      groupsByPkg.set(pkgKey, group)
    }
    group.push(entry)
  }

  const packageGroups: CompiledAdvisoryPackageGroup[] = []
  for (const [pkgKey, entries] of groupsByPkg)
    packageGroups.push({ pkgKey, entries })

  return {
    advisory,
    packageGroups,
  }
}

export function resolveWorstStatusForCompiledEntries(
  currentVersion: string,
  entries: readonly CompiledAdvisoryAffected[],
): AdvisoryMatchStatus {
  const version = parseNormalizedVersion(currentVersion)
  if (!version)
    return 'unknown'

  let hasUnknown = false
  for (let i = 0; i < entries.length; i++) {
    const status = resolveCompiledAffectedStatusFromSemVer(version, entries[i]!)
    if (status === 'affected')
      return 'affected'
    if (status === 'unknown')
      hasUnknown = true
  }
  return hasUnknown ? 'unknown' : 'patched'
}

export function resolveAdvisoryStatus(
  currentVersion: string,
  affected: Pick<AdvisoryAffected, 'affected_range' | 'patched_version'>,
): AdvisoryMatchStatus {
  const version = parseNormalizedVersion(currentVersion)
  if (!version)
    return 'unknown'
  return resolveCompiledAffectedStatusFromSemVer(version, {
    parsedRange: parseGhsaAffectedRange(affected.affected_range),
    patched: compilePatchedVersion(affected.patched_version),
  })
}

export function matchAppPackagesToAdvisories(
  packages: ReadonlyMap<string, string>,
  advisories: readonly Advisory[],
): AppAdvisoryMatch[] {
  if (packages.size === 0 || advisories.length === 0)
    return []

  const items: AppAdvisoryMatch[] = []
  for (const advisory of advisories) {
    for (const affected of advisory.affected) {
      const pkgKey = normalizePackageName(affected.package)
      const currentVersion = packages.get(pkgKey)
      if (currentVersion === undefined)
        continue
      items.push({
        package: affected.package,
        current_version: currentVersion,
        advisory,
        affected,
        status: resolveAdvisoryStatus(currentVersion, affected),
      })
    }
  }
  items.sort((a, b) => {
    const byPackage = a.package.localeCompare(b.package)
    if (byPackage !== 0)
      return byPackage
    return a.advisory.id.localeCompare(b.advisory.id)
  })
  return items
}
