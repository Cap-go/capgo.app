import { tryParse } from '@std/semver'
import { fixSemver } from './utils.ts'

// fixSemver pads one or two components with zeroes. With at most 15 ASCII
// digits, even a single component is below Number.MAX_SAFE_INTEGER.
function isShortDecimalBuild(version: string): boolean {
  if (typeof version !== 'string' || version.length > 15)
    return false

  let start = 0
  let dots = 0
  for (let i = 0; i < version.length; i++) {
    const code = version.codePointAt(i) ?? -1
    if (code === 46) {
      if (i === start || ++dots > 2)
        return false
      start = i + 1
    }
    else if (code < 48 || code > 57 || (i === start + 1 && version.codePointAt(start) === 48)) {
      return false
    }
  }
  return start < version.length
}

export function isValidNativeBuild(version: string): boolean {
  return isShortDecimalBuild(version) || Boolean(tryParse(fixSemver(version)))
}
