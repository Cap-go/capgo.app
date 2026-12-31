const docs = 'https://capgo.app/docs/builder/troubleshooting/'

interface LineMatch {
  start: number
  end: number
}

interface LogMatch {
  lineStart: number
  lineEnd: number
  matchStart: number
  matchEnd: number
}

interface Symptom {
  match: (logs: string) => LogMatch | null
  section: string
  meaning: string
  steps: string[]
}

const PROVISIONING_PROFILE = 'provisioning profile'
const DOES_NOT_INCLUDE = 'does not include'
const DOESNT_PREFIX = 'doesn'
const DOESNT_SUFFIX = 't include'
const DOESNT_INCLUDE_LEN = DOESNT_PREFIX.length + 1 + DOESNT_SUFFIX.length
const CERTIFICATE = 'certificate'
const INLINE_LINE_TERMINATOR_RE = /[\r\u2028\u2029]/

// Prefix-factored literal-only alternations (no wildcards or quantifiers): strictly O(N) with zero backtracking.
const ANY_SYMPTOM_ANCHOR_RE = /code(?: signing failed|sign)|p(?:rovisioning profile|assword was incorrect|od install failed)|key(?:store (?:password incorrect|was tampered with)| alias not found)|alias |gradle build failed|FAILURE: Build failed with an exception/i
const CODE_SIGNING_FAILED_RE = /code signing failed/i
const CODESIGN_ANCHOR_SOURCE = 'codesign'
const FAILED_SUFFIX_RE = /failed/i
const PROVISIONING_PROFILE_ANCHOR_SOURCE = 'provisioning profile'
const CERTIFICATE_SUFFIX_RE = /certificate/i
const KEYSTORE_PASSWORD_RE = /keystore (?:password incorrect|was tampered with)|password was incorrect/i
const KEY_ALIAS_NOT_FOUND_RE = /key alias not found/i
const ALIAS_ANCHOR_SOURCE = 'alias '
const DOES_NOT_EXIST_SUFFIX_RE = / does not exist/i
const POD_INSTALL_FAILED_RE = /pod install failed/i
const GRADLE_BUILD_FAILED_RE = /gradle build failed|FAILURE: Build failed with an exception/i

function toAsciiLowerCase(text: string): string {
  const lower = text.toLowerCase()
  // Fast path: native toLowerCase() is 1:1 with UTF-16 indices and JS /i (non-/u) ASCII folding
  // unless U+0130 (expands length) or U+212A (Kelvin sign -> 'k') is present.
  if (lower.length === text.length && !text.includes('\u212A'))
    return lower
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text[i]
  }
  return out
}

function getLineBounds(text: string, index: number): { lineStart: number, lineEnd: number } {
  const lineStart = index === 0 ? 0 : text.lastIndexOf('\n', index - 1) + 1
  const nextNl = text.indexOf('\n', index)
  return { lineStart, lineEnd: nextNl === -1 ? text.length : nextNl }
}

function hasInlineLineTerminator(text: string, start: number, end: number): boolean {
  const cr = text.indexOf('\r', start)
  if (cr !== -1 && cr < end)
    return true
  const ls = text.indexOf('\u2028', start)
  if (ls !== -1 && ls < end)
    return true
  const ps = text.indexOf('\u2029', start)
  return ps !== -1 && ps < end
}

function matchLineWithSegments(
  lineLower: string,
  matcher: (segment: string) => LineMatch | null,
): LineMatch | null {
  const direct = matcher(lineLower)
  if (!direct)
    return null
  if (!hasInlineLineTerminator(lineLower, direct.start, direct.end))
    return direct

  let offset = 0
  for (const segment of lineLower.split(INLINE_LINE_TERMINATOR_RE)) {
    if (segment.length > 0) {
      const match = matcher(segment)
      if (match)
        return { start: offset + match.start, end: offset + match.end }
    }
    offset += segment.length + 1
  }
  return null
}

function findLiteralRegex(logs: string, pattern: RegExp): LogMatch | null {
  const exec = pattern.exec(logs)
  if (!exec)
    return null
  const matchStart = exec.index
  const { lineStart, lineEnd } = getLineBounds(logs, matchStart)
  return { lineStart, lineEnd, matchStart, matchEnd: matchStart + exec[0].length }
}

function findEarliestLineMatch(
  logs: string,
  anchorSource: string,
  suffixPattern: RegExp,
  matcher: (segment: string) => LineMatch | null,
  maxMatchStart?: number,
): LogMatch | null {
  const limitStart = maxMatchStart ?? logs.length
  if (limitStart <= 0)
    return null
  if (maxMatchStart === undefined && !suffixPattern.test(logs))
    return null

  const anchorRe = new RegExp(anchorSource, 'gi')
  let hit = anchorRe.exec(logs)
  while (hit && hit.index < limitStart) {
    const { lineStart, lineEnd } = getLineBounds(logs, hit.index)
    const match = matchLineWithSegments(toAsciiLowerCase(logs.slice(lineStart, lineEnd)), matcher)
    if (match) {
      const matchStart = lineStart + match.start
      if (matchStart < limitStart)
        return { lineStart, lineEnd, matchStart, matchEnd: lineStart + match.end }
      return null
    }
    const nextPos = lineEnd + 1
    if (nextPos >= limitStart)
      break
    anchorRe.lastIndex = nextPos
    hit = anchorRe.exec(logs)
  }
  return null
}

function createTwoPartSegmentMatcher(prefix: string, suffix: string) {
  return (segment: string): LineMatch | null => {
    const start = segment.indexOf(prefix)
    if (start === -1)
      return null
    const suffixStart = segment.lastIndexOf(suffix)
    if (suffixStart < start + prefix.length)
      return null
    return { start, end: suffixStart + suffix.length }
  }
}

function matchProvisioningProfileSegment(segment: string): LineMatch | null {
  const start = segment.indexOf(PROVISIONING_PROFILE)
  if (start === -1)
    return null

  const afterProfile = start + PROVISIONING_PROFILE.length
  const doesNotIdx = segment.indexOf(DOES_NOT_INCLUDE, afterProfile)
  let minMidEnd = doesNotIdx === -1 ? Number.POSITIVE_INFINITY : doesNotIdx + DOES_NOT_INCLUDE.length

  let searchFrom = afterProfile
  while (searchFrom + DOESNT_INCLUDE_LEN <= segment.length && searchFrom + DOESNT_INCLUDE_LEN < minMidEnd) {
    const doesntIdx = segment.indexOf(DOESNT_PREFIX, searchFrom)
    if (doesntIdx === -1 || doesntIdx + DOESNT_INCLUDE_LEN > segment.length || doesntIdx + DOESNT_INCLUDE_LEN >= minMidEnd)
      break
    const midCode = segment.charCodeAt(doesntIdx + DOESNT_PREFIX.length)
    if (midCode !== 13 && midCode !== 0x2028 && midCode !== 0x2029 && segment.startsWith(DOESNT_SUFFIX, doesntIdx + DOESNT_PREFIX.length + 1)) {
      minMidEnd = doesntIdx + DOESNT_INCLUDE_LEN
      break
    }
    searchFrom = doesntIdx + DOESNT_PREFIX.length
  }

  if (minMidEnd === Number.POSITIVE_INFINITY)
    return null
  const certIdx = segment.lastIndexOf(CERTIFICATE)
  if (certIdx < minMidEnd)
    return null
  return { start, end: certIdx + CERTIFICATE.length }
}

function findLiteralOrWildcard(
  logs: string,
  literalPattern: RegExp,
  anchorSource: string,
  suffixPattern: RegExp,
  matcher: (segment: string) => LineMatch | null,
): LogMatch | null {
  const literalMatch = findLiteralRegex(logs, literalPattern)
  const wildcardMatch = findEarliestLineMatch(
    logs,
    anchorSource,
    suffixPattern,
    matcher,
    literalMatch?.matchStart,
  )
  return wildcardMatch ?? literalMatch
}

const matchCodesignSegment = createTwoPartSegmentMatcher('codesign', 'failed')
const matchAliasSegment = createTwoPartSegmentMatcher('alias ', ' does not exist')

// Match documented symptoms only; these are checks to make, not proof of a root cause.
const symptoms: readonly Symptom[] = [
  {
    match: logs => findLiteralOrWildcard(logs, CODE_SIGNING_FAILED_RE, CODESIGN_ANCHOR_SOURCE, FAILED_SUFFIX_RE, matchCodesignSegment),
    section: 'code-signing-failed',
    meaning: 'Native signing failed.',
    steps: ['Verify the certificate type matches the build distribution type, and check that the provisioning profile is valid for the app and includes the signing certificate.'],
  },
  {
    match: logs => findEarliestLineMatch(logs, PROVISIONING_PROFILE_ANCHOR_SOURCE, CERTIFICATE_SUFFIX_RE, matchProvisioningProfileSegment),
    section: 'provisioning-profile-doesnt-include-signing-certificate',
    meaning: 'The provisioning profile does not include the signing certificate.',
    steps: ['Download the current profile from Apple and verify that it includes the certificate used for this build before updating credentials.'],
  },
  {
    match: logs => findLiteralRegex(logs, KEYSTORE_PASSWORD_RE),
    section: 'keystore-password-incorrect',
    meaning: 'Android signing could not unlock the keystore.',
    steps: ['Verify the keystore and key passwords locally, check the configured signing variables, and verify the base64 keystore encoding. Never print passwords in chat or logs.'],
  },
  {
    match: logs => findLiteralOrWildcard(logs, KEY_ALIAS_NOT_FOUND_RE, ALIAS_ANCHOR_SOURCE, DOES_NOT_EXIST_SUFFIX_RE, matchAliasSegment),
    section: 'key-alias-not-found',
    meaning: 'The configured Android signing alias is absent from the keystore.',
    steps: ['List the keystore aliases locally and set KEYSTORE_KEY_ALIAS to the correct existing alias.'],
  },
  {
    match: logs => findLiteralRegex(logs, POD_INSTALL_FAILED_RE),
    section: 'pod-install-failed',
    meaning: 'CocoaPods dependency installation failed.',
    steps: ['Inspect the preceding dependency resolution error, verify Podfile dependencies and versions, and reproduce pod install locally.'],
  },
  {
    match: logs => findLiteralRegex(logs, GRADLE_BUILD_FAILED_RE),
    section: 'gradle-build-failed',
    meaning: 'Gradle reported a build failure; this line alone does not identify the cause.',
    steps: ['Read the first error under What went wrong and the preceding compiler output. Verify Gradle/dependency versions and reproduce the failing task locally.'],
  },
]

function extractEvidence(logs: string, { lineStart, lineEnd, matchStart, matchEnd }: LogMatch): string {
  const matchLength = matchEnd - matchStart
  if (matchLength > 1000)
    return `${logs.slice(matchStart, matchStart + 497)} [...] ${logs.slice(matchEnd - 496, matchEnd)}`
  const relStart = matchStart - lineStart
  const relEnd = matchEnd - lineStart
  const start = Math.max(0, relStart - 200)
  const sliceStart = Math.max(start, relEnd - 1000)
  const sliceEnd = Math.min(lineEnd - lineStart, Math.max(start + 1000, relEnd))
  return logs.slice(lineStart + sliceStart, lineStart + sliceEnd)
}

export function explainBuildLogs(logs: string) {
  if (!logs)
    return []
  const firstAnchor = ANY_SYMPTOM_ANCHOR_RE.exec(logs)
  if (!firstAnchor)
    return []
  // No symptom can match on any line before the earliest symptom anchor.
  const { lineStart } = getLineBounds(logs, firstAnchor.index)
  const relevantLogs = lineStart === 0 ? logs : logs.slice(lineStart)
  return symptoms.flatMap((symptom) => {
    const match = symptom.match(relevantLogs)
    if (!match)
      return []
    return [{
      classification: 'error',
      evidence: extractEvidence(relevantLogs, match),
      meaning: symptom.meaning,
      next_steps: symptom.steps,
      docs_url: `${docs}#${symptom.section}`,
      confidence: 'documented_symptom',
    }]
  })
}

export function explainBuildStatus(status: string) {
  const normal = ['pending', 'queued', 'running', 'building', 'uploading', 'succeeded', 'completed'].includes(status)
  const failed = ['failed', 'timeout', 'timed_out'].includes(status)
  return {
    classification: normal ? 'normal' : failed ? 'error' : status === 'cancelled' ? 'cancelled' : 'unknown',
    meaning: normal ? 'This is an expected build lifecycle state.' : failed ? 'The build did not succeed. Read its logs to identify the cause.' : status === 'cancelled' ? 'The build was cancelled; this alone does not establish a compiler or signing failure.' : 'This status is not classified. Inspect status details and logs.',
    next_steps: failed ? ['Read a build log snapshot, identify the first causal error, and compare it with the builder troubleshooting guide before proposing a fix.'] : [],
    docs_url: docs,
  }
}
