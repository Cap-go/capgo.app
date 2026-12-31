import { tryParse } from '@std/semver'
import { fixSemver } from './utils.ts'

// Per isolate, retain only the fact that a short numeric build parsed.
// Never keep prerelease/build metadata, request objects or update decisions.
const validBuilds = new Set<string>()
const MAX_BUILDS = 128
const MAX_BUILD_LENGTH = 12

export function isValidNativeBuild(version: string): boolean {
  const short = version.length <= MAX_BUILD_LENGTH
  if (short && validBuilds.has(version))
    return true
  if (!tryParse(fixSemver(version)))
    return false

  if (short && /^[\d.]+$/.test(version)) {
    if (validBuilds.size >= MAX_BUILDS)
      validBuilds.clear()
    validBuilds.add(version)
  }
  return true
}
