import { fixSemver } from './utils.ts'

export const MAX_REVIEW_HOLD_VERSIONS = 50
export const MAX_REVIEW_HOLD_VERSION_LENGTH = 64

export function normalizeReviewHoldVersion(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_REVIEW_HOLD_VERSION_LENGTH || /\s/.test(trimmed))
    return null
  return trimmed
}

export function normalizeReviewHoldVersions(values: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of values) {
    const version = normalizeReviewHoldVersion(raw)
    if (!version || seen.has(version))
      continue
    seen.add(version)
    normalized.push(version)
  }
  return normalized
}

function canonicalVersionKey(version: string): string {
  const trimmed = version.trim()
  const fixed = fixSemver(trimmed)
  return fixed || trimmed
}

/**
 * Checks whether a device's native `version_build` is currently held on the
 * channel's `review_hold_versions` list. Matches either the exact trimmed
 * string or the normalized semver form (`fixSemver`, e.g. `1.5` <-> `1.5.0`).
 */
export function isNativeVersionOnReviewHold(
  reviewHoldVersions: readonly string[] | null | undefined,
  versionBuild: string | null | undefined,
): boolean {
  if (!Array.isArray(reviewHoldVersions) || reviewHoldVersions.length === 0)
    return false
  if (typeof versionBuild !== 'string')
    return false
  const trimmedBuild = versionBuild.trim()
  if (!trimmedBuild)
    return false
  const canonicalBuild = canonicalVersionKey(trimmedBuild)
  for (const entry of reviewHoldVersions) {
    if (typeof entry !== 'string')
      continue
    const trimmedEntry = entry.trim()
    if (!trimmedEntry)
      continue
    if (trimmedEntry === trimmedBuild || canonicalVersionKey(trimmedEntry) === canonicalBuild)
      return true
  }
  return false
}
