import type { SemVer } from '@std/semver'
import { tryParse } from '@std/semver'
import { CliUserError } from './cli-user-error'

/** Match backend `fixSemver` for short native-style version strings (1 → 1.0.0, 1.0 → 1.0.0). */
export function fixSemver(version: string): string {
  if (version === 'builtin' || version === 'unknown')
    return '0.0.0'
  const nbPoint = (version.match(/\./g) ?? []).length
  if (nbPoint === 0)
    return `${version}.0.0`
  if (nbPoint === 1)
    return `${version}.0`
  return version
}

/**
 * Parse a user-supplied version for CLI comparisons and API calls.
 * Accepts two-segment values documented in cleanup examples (--bundle=1.0).
 */
export function parseFlexibleSemver(version: string, label = 'version'): SemVer {
  const trimmed = version.trim()
  // Reserved bundle names are not versions; fixSemver would turn them into 0.0.0 and widen a cleanup range.
  if (trimmed === 'builtin' || trimmed === 'unknown') {
    throw new CliUserError(
      `${label} "${version}" is a reserved bundle name, not a version. Use three numbers like 1.0.0 (see https://semver.org/).`,
      { version },
    )
  }
  for (const candidate of [trimmed, fixSemver(trimmed)]) {
    const parsed = tryParse(candidate)
    if (parsed)
      return parsed
  }
  throw new CliUserError(
    `${label} "${version}" is not valid semver. Use three numbers like 1.0.0 (see https://semver.org/).`,
    { version },
  )
}
