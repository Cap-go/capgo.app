import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compare, valid as isValidSemver } from 'semver'

export const PUBLISHED_CLI_TAG_PREFIX = 'cli-'
export const PUBLISHED_CLI_TAG_PATTERN = /^cli-[0-9]/
export const PUBLISHED_CLI_RPC_PATTERN = /\.rpc\(\s*['"`]([a-z][a-z0-9_]*)['"`]/g

export interface PublishedCliRpcCall {
  name: string
  /** null when the RPC argument expression cannot be resolved statically (e.g. a variable). */
  argKeys: string[] | null
}

export interface PublishedCliContractBackfillStats {
  isShallow: boolean
  hasPromisor: boolean
  backfillMs: number
  blobsFetched: number
}

export interface PublishedCliRpcContractResolution {
  rpcSourceTag: string
  rpcCalls: PublishedCliRpcCall[]
  gitGrepCalls: number
  backfill: PublishedCliContractBackfillStats
}

export interface PublishedCliContractLoadResult {
  tag: string
  npmVersion: string
  rpcSourceTag: string
  rpcCalls: PublishedCliRpcCall[]
  timingsMs: {
    tagListing: number
    npm: number
    rpcResolution: number
    total: number
  }
  gitGrepCalls: number
  backfill: PublishedCliContractBackfillStats
}

export type GitRunner = (args: string[]) => string

const PUBLISHED_CLI_RPC_FLOOR_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'published-cli-rpc-floor.json',
)

const GIT_CHILD_MAX_BUFFER_BYTES = 64 * 1024 * 1024

function defaultGitRunner(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: GIT_CHILD_MAX_BUFFER_BYTES }).trim()
}

function emptyPublishedCliContractBackfillStats(): PublishedCliContractBackfillStats {
  return {
    isShallow: false,
    hasPromisor: false,
    backfillMs: 0,
    blobsFetched: 0,
  }
}

export function isGitRepositoryShallow(runGit: GitRunner = defaultGitRunner): boolean {
  return runGit(['rev-parse', '--is-shallow-repository']).trim() === 'true'
}

export function hasGitPromisorRemote(runGit: GitRunner = defaultGitRunner): boolean {
  try {
    return runGit(['config', '--get', 'remote.origin.promisor']).trim().length > 0
  }
  catch {
    return false
  }
}

function isGitFetchFailure(error: unknown) {
  return !!error && typeof error === 'object' && 'status' in error
}

function listPublishedCliTagsForContractRange(
  floorTag: string,
  sourceTag: string,
  runGit: GitRunner,
): string[] {
  return listPublishedCliTags(runGit)
    .filter(tag => comparePublishedCliTags(tag, floorTag) >= 0 && comparePublishedCliTags(tag, sourceTag) <= 0)
    .sort(comparePublishedCliTags)
}

export function listMissingCliSrcBlobOids(tags: string[], runGit: GitRunner = defaultGitRunner): string[] {
  if (tags.length === 0)
    return []

  const output = runGit(['rev-list', '--objects', '--missing=print', ...tags, '--', 'cli/src'])
  const missing = new Set<string>()

  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed)
      continue

    if (trimmed.endsWith(' missing')) {
      missing.add(trimmed.slice(0, -' missing'.length).split(/\s+/)[0]!)
      continue
    }

    if (trimmed.startsWith('?') && trimmed.includes(' ')) {
      const oid = trimmed.split(/\s+/)[0]!
      if (oid !== '?')
        missing.add(oid.replace(/^\?/, ''))
    }
  }

  return [...missing]
}

export function fetchMissingGitObjects(oids: string[], runGit: GitRunner = defaultGitRunner): number {
  if (oids.length === 0)
    return 0

  const batchSize = 200
  for (let index = 0; index < oids.length; index += batchSize) {
    const batch = oids.slice(index, index + batchSize)
    try {
      runGit(['fetch', 'origin', ...batch])
    }
    catch (error) {
      if (!isGitFetchFailure(error))
        throw error
    }
  }

  return oids.length
}

export function backfillPublishedCliContractIfNeeded(
  floorTag: string,
  sourceTag: string,
  runGit: GitRunner = defaultGitRunner,
): PublishedCliContractBackfillStats {
  const isShallow = isGitRepositoryShallow(runGit)
  const hasPromisor = hasGitPromisorRemote(runGit)
  if (!isShallow && !hasPromisor)
    return { isShallow, hasPromisor, backfillMs: 0, blobsFetched: 0 }

  const startedAt = Date.now()
  const tags = listPublishedCliTagsForContractRange(floorTag, sourceTag, runGit)
  const missingOids = listMissingCliSrcBlobOids(tags, runGit)
  const blobsFetched = fetchMissingGitObjects(missingOids, runGit)

  return {
    isShallow,
    hasPromisor,
    backfillMs: Date.now() - startedAt,
    blobsFetched,
  }
}

export function comparePublishedCliTags(left: string, right: string): number {
  const leftVersion = left.slice(PUBLISHED_CLI_TAG_PREFIX.length)
  const rightVersion = right.slice(PUBLISHED_CLI_TAG_PREFIX.length)

  if (isValidSemver(leftVersion) && isValidSemver(rightVersion))
    return compare(leftVersion, rightVersion)

  const parse = (tag: string) => tag.replace(PUBLISHED_CLI_TAG_PREFIX, '').split(/[.-]/).map(part => Number.parseInt(part, 10) || 0)
  const leftParts = parse(left)
  const rightParts = parse(right)
  const length = Math.max(leftParts.length, rightParts.length)

  for (let index = 0; index < length; index++) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0)
    if (delta !== 0)
      return delta
  }

  return 0
}

function listPublishedCliTags(runGit: GitRunner): string[] {
  const output = runGit(['tag', '-l', `${PUBLISHED_CLI_TAG_PREFIX}*`])
  const tags = output
    .split('\n')
    .map(tag => tag.trim())
    .filter(tag => PUBLISHED_CLI_TAG_PATTERN.test(tag))

  if (tags.length === 0)
    throw new Error(`No published CLI tags found (expected ${PUBLISHED_CLI_TAG_PREFIX}<semver>)`)

  return tags.sort(comparePublishedCliTags)
}

export function resolveLatestPublishedCliTag(runGit: GitRunner = defaultGitRunner): string {
  return listPublishedCliTags(runGit).at(-1)!
}

export function resolvePublishedCliNpmVersion(tag: string): string {
  if (!PUBLISHED_CLI_TAG_PATTERN.test(tag))
    throw new Error(`Expected a published CLI tag, got ${tag}`)

  return tag.slice(PUBLISHED_CLI_TAG_PREFIX.length)
}

type NpmRunner = (args: string[]) => string

function defaultNpmRunner(args: string[]): string {
  return execFileSync('npm', args, { encoding: 'utf8' }).trim()
}

export function normalizePublishedCliNpmVersions(parsed: unknown): string[] {
  if (Array.isArray(parsed))
    return parsed.filter((version): version is string => typeof version === 'string')

  if (typeof parsed === 'string')
    return [parsed]

  throw new Error(`Unexpected @capgo/cli versions response: ${JSON.stringify(parsed)}`)
}

export type RegistryCliVersionRunner = (version: string) => boolean

export const REGISTRY_CLI_VERSION_CURL_MAX_TIME_SECONDS = 10

export function buildRegistryCliVersionCurlArgs(version: string): string[] {
  return [
    '-sf',
    '--max-time',
    String(REGISTRY_CLI_VERSION_CURL_MAX_TIME_SECONDS),
    `https://registry.npmjs.org/@capgo/cli/${version}`,
  ]
}

function defaultRegistryCliVersionRunner(version: string): boolean {
  try {
    execFileSync('curl', buildRegistryCliVersionCurlArgs(version), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return true
  }
  catch {
    return false
  }
}

export function npmCliVersionManifestExists(
  version: string,
  registryExists: RegistryCliVersionRunner = defaultRegistryCliVersionRunner,
): boolean {
  return registryExists(version)
}

export function resolvePublishedCliNpmInstallVersion(
  tag: string,
  runNpm: NpmRunner = defaultNpmRunner,
  registryExists: RegistryCliVersionRunner = defaultRegistryCliVersionRunner,
): string {
  const targetVersion = resolvePublishedCliNpmVersion(tag)
  if (npmCliVersionManifestExists(targetVersion, registryExists))
    return targetVersion

  const publishedVersions = normalizePublishedCliNpmVersions(JSON.parse(runNpm(['view', '@capgo/cli', 'versions', '--json'])))

  if (publishedVersions.includes(targetVersion))
    return targetVersion

  const installable = publishedVersions
    .filter(version => comparePublishedCliTags(`${PUBLISHED_CLI_TAG_PREFIX}${version}`, tag) <= 0)
    .sort((left, right) => comparePublishedCliTags(`${PUBLISHED_CLI_TAG_PREFIX}${left}`, `${PUBLISHED_CLI_TAG_PREFIX}${right}`))
    .at(-1)

  if (!installable) {
    throw new Error(
      `No published @capgo/cli npm version found for git tag ${tag}. `
      + `Latest npm release is ${publishedVersions.at(-1) ?? 'unknown'}.`,
    )
  }

  return installable
}

export function resolvePublishedCliRpcSourceTag(
  latestTag: string,
  npmInstallVersion: string,
  runGit: GitRunner = defaultGitRunner,
): string {
  const latestVersion = resolvePublishedCliNpmVersion(latestTag)
  if (latestVersion === npmInstallVersion)
    return latestTag

  const installTag = `${PUBLISHED_CLI_TAG_PREFIX}${npmInstallVersion}`
  try {
    runGit(['rev-parse', '-q', '--verify', `refs/tags/${installTag}`])
    return installTag
  }
  catch {
    throw new Error(
      `Published CLI npm version ${npmInstallVersion} has no matching git tag ${installTag}. `
      + `Cannot verify RPC contract without the CLI source for the package under test.`,
    )
  }
}

function findMatchingCloseParen(source: string, openParenIndex: number): number {
  let depth = 0
  let inString: '"' | '\'' | '`' | null = null
  let escaped = false

  for (let index = openParenIndex; index < source.length; index++) {
    const char = source[index]

    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === inString)
        inString = null
      continue
    }

    if (char === '"' || char === '\'' || char === '`') {
      inString = char
      continue
    }

    if (char === '(')
      depth++
    else if (char === ')') {
      depth--
      if (depth === 0)
        return index
    }
  }

  return -1
}

function extractKeysFromObjectLiteral(source: string, objectStart: number): string[] {
  let depth = 0
  let inString: '"' | '\'' | '`' | null = null
  let escaped = false

  for (let index = objectStart; index < source.length; index++) {
    const char = source[index]

    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === inString)
        inString = null
      continue
    }

    if (char === '"' || char === '\'' || char === '`') {
      inString = char
      continue
    }

    if (char === '{') {
      depth++
      continue
    }

    if (char === '}') {
      depth--
      if (depth === 0) {
        const argsSource = source.slice(objectStart + 1, index)
        const keys = new Set<string>()
        for (const segment of splitTopLevelArgSegments(argsSource)) {
          const trimmed = segment.trim()
          if (!trimmed)
            continue

          const explicit = trimmed.match(/^([a-zA-Z_][\w]*)\s*:/)
          if (explicit) {
            keys.add(explicit[1]!)
            continue
          }

          const shorthand = trimmed.match(/^([a-zA-Z_][\w]*)$/)
          if (shorthand)
            keys.add(shorthand[1]!)
        }

        return [...keys].sort()
      }
    }
  }

  return []
}

function extractArgKeysFromRpcArgExpression(source: string, argStart: number, rpcCloseParen: number): string[] {
  const keys = new Set<string>()
  let inString: '"' | '\'' | '`' | null = null
  let escaped = false
  let braceDepth = 0

  for (let index = argStart; index < rpcCloseParen; index++) {
    const char = source[index]

    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === inString)
        inString = null
      continue
    }

    if (char === '"' || char === '\'' || char === '`') {
      inString = char
      continue
    }

    if (char === '{') {
      if (braceDepth === 0) {
        for (const key of extractKeysFromObjectLiteral(source, index))
          keys.add(key)
      }
      braceDepth++
      continue
    }

    if (char === '}')
      braceDepth--
  }

  return [...keys].sort()
}

export function extractArgKeysFromRpcCall(source: string, afterRpcNameIndex: number): string[] | null {
  const rpcOpenParenIndex = source.lastIndexOf('(', afterRpcNameIndex)
  if (rpcOpenParenIndex === -1)
    return []

  const rpcCloseParen = findMatchingCloseParen(source, rpcOpenParenIndex)
  if (rpcCloseParen === -1)
    return []

  let cursor = afterRpcNameIndex
  const castMatch = source.slice(cursor).match(/^\s*as\s+any/)
  if (castMatch)
    cursor += castMatch[0].length

  const remainder = source.slice(cursor).trimStart()
  if (remainder.startsWith(')'))
    return []

  const commaMatch = source.slice(cursor).match(/^\s*,/)
  if (!commaMatch)
    return null

  cursor += commaMatch[0].length
  const afterComma = source.slice(cursor).trimStart()
  if (afterComma.startsWith('{')) {
    const objectStart = source.indexOf('{', cursor)
    if (objectStart === -1 || objectStart >= rpcCloseParen)
      return null

    return extractKeysFromObjectLiteral(source, objectStart)
  }

  const keys = extractArgKeysFromRpcArgExpression(source, cursor, rpcCloseParen)
  if (keys.length > 0)
    return keys

  const argExpression = source.slice(cursor, rpcCloseParen).trim()
  return argExpression ? null : []
}

function splitTopLevelArgSegments(source: string): string[] {
  const segments: string[] = []
  let start = 0
  let depth = 0
  let inString: '"' | '\'' | '`' | null = null
  let escaped = false

  for (let index = 0; index < source.length; index++) {
    const char = source[index]

    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === inString)
        inString = null
      continue
    }

    if (char === '"' || char === '\'' || char === '`') {
      inString = char
      continue
    }

    if (char === '{' || char === '[' || char === '(')
      depth++
    else if (char === '}' || char === ']' || char === ')')
      depth--
    else if (char === ',' && depth === 0) {
      segments.push(source.slice(start, index))
      start = index + 1
    }
  }

  if (start < source.length)
    segments.push(source.slice(start))

  return segments
}

function formatPublishedCliRpcCallKey(call: PublishedCliRpcCall): string {
  if (call.argKeys === null)
    return `${call.name}(?)`
  return `${call.name}(${call.argKeys.join(',')})`
}

function comparePublishedCliRpcCalls(left: PublishedCliRpcCall, right: PublishedCliRpcCall): number {
  const byName = left.name.localeCompare(right.name)
  if (byName !== 0)
    return byName
  return formatPublishedCliRpcCallKey(left).localeCompare(formatPublishedCliRpcCallKey(right))
}

function rpcNameEndIndex(source: string, match: RegExpMatchArray): number {
  return (match.index ?? 0) + match[0].length
}

export function extractPublishedCliRpcCallsFromSource(source: string): PublishedCliRpcCall[] {
  const calls = new Map<string, PublishedCliRpcCall>()

  for (const match of source.matchAll(PUBLISHED_CLI_RPC_PATTERN)) {
    const name = match[1]!
    const argKeys = extractArgKeysFromRpcCall(source, rpcNameEndIndex(source, match))
    const call = { name, argKeys }
    calls.set(formatPublishedCliRpcCallKey(call), call)
  }

  return [...calls.values()].sort(comparePublishedCliRpcCalls)
}

// git grep exits 1 when nothing matches: that is an empty result, not a failure.
function isGitGrepNoMatch(error: unknown) {
  return !!error && typeof error === 'object' && 'status' in error && error.status === 1
}

export function extractPublishedCliRpcCalls(tag: string, runGit: GitRunner = defaultGitRunner): PublishedCliRpcCall[] {
  let output: string
  try {
    output = runGit(['grep', '-l', '-E', String.raw`\.rpc\(["'\`][a-z][a-z0-9_]*["'\`]`, tag, '--', 'cli/src'])
  }
  catch (error) {
    if (isGitGrepNoMatch(error))
      return []
    throw error
  }
  const files = output
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map((line) => {
      const tagPrefix = `${tag}:`
      return line.startsWith(tagPrefix) ? line.slice(tagPrefix.length) : line
    })

  const calls = new Map<string, PublishedCliRpcCall>()
  for (const file of files) {
    const source = runGit(['show', `${tag}:${file}`])
    for (const call of extractPublishedCliRpcCallsFromSource(source)) {
      calls.set(formatPublishedCliRpcCallKey(call), call)
    }
  }

  return [...calls.values()].sort(comparePublishedCliRpcCalls)
}

const PUBLISHED_CLI_RPC_GREP_PATTERN = String.raw`\.rpc\(["'\`][a-z][a-z0-9_]*["'\`]`

function extractPublishedCliRpcCallsForFiles(
  tag: string,
  files: string[],
  runGit: GitRunner,
): PublishedCliRpcCall[] {
  const calls = new Map<string, PublishedCliRpcCall>()
  for (const file of files) {
    const source = runGit(['show', `${tag}:${file}`])
    for (const call of extractPublishedCliRpcCallsFromSource(source)) {
      calls.set(formatPublishedCliRpcCallKey(call), call)
    }
  }

  return [...calls.values()].sort(comparePublishedCliRpcCalls)
}

function findNewestPublishedCliRpcTagInRange(
  tagsInRange: string[],
  runGit: GitRunner,
  onGitGrep: () => void,
): { rpcSourceTag: string, rpcCalls: PublishedCliRpcCall[] } | null {
  if (tagsInRange.length === 0)
    return null

  onGitGrep()
  let output: string
  try {
    output = runGit(['grep', '-l', '-E', PUBLISHED_CLI_RPC_GREP_PATTERN, ...tagsInRange, '--', 'cli/src'])
  }
  catch (error) {
    if (isGitGrepNoMatch(error))
      return null
    throw error
  }

  const filesByTag = new Map<string, string[]>()
  for (const line of output.split('\n').map(entry => entry.trim()).filter(Boolean)) {
    const colonIndex = line.indexOf(':')
    if (colonIndex <= 0)
      continue
    const tag = line.slice(0, colonIndex)
    const file = line.slice(colonIndex + 1)
    const files = filesByTag.get(tag) ?? []
    files.push(file)
    filesByTag.set(tag, files)
  }

  const tagsWithHits = [...filesByTag.keys()]
    .filter(tag => tagsInRange.includes(tag))
    .sort(comparePublishedCliTags)

  if (tagsWithHits.length === 0)
    return null

  const rpcSourceTag = tagsWithHits.at(-1)!
  const rpcCalls = extractPublishedCliRpcCallsForFiles(rpcSourceTag, filesByTag.get(rpcSourceTag) ?? [], runGit)
  if (rpcCalls.length === 0)
    return null

  return { rpcSourceTag, rpcCalls }
}

export function loadPublishedCliRpcFloorTag(): string {
  const raw = JSON.parse(readFileSync(PUBLISHED_CLI_RPC_FLOOR_PATH, 'utf8')) as { floorTag?: string }
  const floorTag = raw.floorTag?.trim()
  if (!floorTag || !PUBLISHED_CLI_TAG_PATTERN.test(floorTag)) {
    throw new Error(
      `${PUBLISHED_CLI_RPC_FLOOR_PATH} must set floorTag to a published CLI tag (for example cli-8.90.0).`,
    )
  }
  return floorTag
}

function formatPublishedCliRpcCallKeyList(calls: PublishedCliRpcCall[]): string {
  return calls.map(formatPublishedCliRpcCallKey).join(', ')
}

function publishedCliRpcCallSetsEqual(left: PublishedCliRpcCall[], right: PublishedCliRpcCall[]): boolean {
  return formatPublishedCliRpcCallKeyList(left) === formatPublishedCliRpcCallKeyList(right)
}

export const PUBLISHED_CLI_RPC_PICKAXE_PATTERN = String.raw`\.rpc\(`

export function pickaxePatchHasOnlyRpcRemovals(patch: string): boolean {
  if (!patch.trim())
    return false

  let hasMinusRpc = false
  let hasPlusRpc = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('---') || line.startsWith('+++'))
      continue
    if (line.startsWith('-') && /\.rpc\(/.test(line))
      hasMinusRpc = true
    if (line.startsWith('+') && /\.rpc\(/.test(line))
      hasPlusRpc = true
  }

  return hasMinusRpc && !hasPlusRpc
}

export function pickaxePatchRequiresIntermediateVerification(patch: string): boolean {
  if (!patch.trim())
    return false

  for (const line of patch.split('\n')) {
    if (line.startsWith('+++'))
      continue
    if (line.startsWith('+') && /\.rpc\(/.test(line))
      return true
  }

  return false
}

function listIntermediatePublishedCliTagsBetween(
  floorTag: string,
  sourceTag: string,
  runGit: GitRunner,
): string[] {
  return listPublishedCliTags(runGit)
    .filter(tag => comparePublishedCliTags(tag, floorTag) > 0 && comparePublishedCliTags(tag, sourceTag) <= 0)
    .sort(comparePublishedCliTags)
}

export function gitLogRpcPickaxePatch(floorTag: string, sourceTag: string, runGit: GitRunner): string {
  if (comparePublishedCliTags(floorTag, sourceTag) >= 0)
    return ''

  try {
    return runGit(['log', `${floorTag}..${sourceTag}`, '-G', PUBLISHED_CLI_RPC_PICKAXE_PATTERN, '-p', '--', 'cli/src'])
  }
  catch (error) {
    if (isGitGrepNoMatch(error))
      return ''
    throw error
  }
}

function extractPublishedCliRpcCallsCountingGreps(
  tag: string,
  runGit: GitRunner,
  onGitGrep: () => void,
): PublishedCliRpcCall[] {
  onGitGrep()
  return extractPublishedCliRpcCalls(tag, runGit)
}

function resolvePublishedCliRpcContractAtFloor(
  floorTag: string,
  sourceTag: string,
  runGit: GitRunner,
  onGitGrep: () => void,
  repositoryShape: { isShallow: boolean, hasPromisor: boolean },
): { rpcSourceTag: string, rpcCalls: PublishedCliRpcCall[] } {
  const floorCalls = extractPublishedCliRpcCallsCountingGreps(floorTag, runGit, onGitGrep)
  if (floorCalls.length === 0) {
    throw new Error(
      `Published CLI RPC floor tag ${floorTag} no longer calls PostgREST .rpc( in cli/src. `
      + `Update scripts/published-cli-rpc-floor.json or restore the floor contract before using the fast path.`,
    )
  }

  if (comparePublishedCliTags(floorTag, sourceTag) >= 0)
    return { rpcSourceTag: floorTag, rpcCalls: floorCalls }

  const intermediateTagCount = listIntermediatePublishedCliTagsBetween(floorTag, sourceTag, runGit).length
  const historyIsPartial = repositoryShape.isShallow || repositoryShape.hasPromisor
  const pickaxePatch = historyIsPartial
    ? ''
    : gitLogRpcPickaxePatch(floorTag, sourceTag, runGit)

  if (pickaxePatch.trim() && pickaxePatchHasOnlyRpcRemovals(pickaxePatch))
    return { rpcSourceTag: floorTag, rpcCalls: floorCalls }

  const mustWalkIntermediateTags = historyIsPartial
    ? intermediateTagCount > 0
    : (pickaxePatchRequiresIntermediateVerification(pickaxePatch)
      || (!pickaxePatch.trim() && intermediateTagCount > 0))

  if (!mustWalkIntermediateTags)
    return { rpcSourceTag: floorTag, rpcCalls: floorCalls }

  const tagsInRange = listPublishedCliTagsForContractRange(floorTag, sourceTag, runGit)
  const newestInRange = findNewestPublishedCliRpcTagInRange(tagsInRange, runGit, onGitGrep)
  if (!newestInRange) {
    if (pickaxePatchRequiresIntermediateVerification(pickaxePatch)) {
      throw new Error(
        `Published CLI pickaxe found .rpc( changes between ${floorTag} and ${sourceTag}, `
        + `but no published cli tag in range still calls .rpc(. Refusing silent floor fallback.`,
      )
    }

    return { rpcSourceTag: floorTag, rpcCalls: floorCalls }
  }

  if (comparePublishedCliTags(newestInRange.rpcSourceTag, floorTag) <= 0)
    return { rpcSourceTag: floorTag, rpcCalls: floorCalls }

  if (!publishedCliRpcCallSetsEqual(newestInRange.rpcCalls, floorCalls)) {
    throw new Error(
      `Published CLI tag ${newestInRange.rpcSourceTag} reintroduced RPC calls `
      + `(${formatPublishedCliRpcCallKeyList(newestInRange.rpcCalls)}) `
      + `that differ from the floor tag ${floorTag} (${formatPublishedCliRpcCallKeyList(floorCalls)}). `
      + `Update scripts/published-cli-rpc-floor.json or tighten backend grants before skipping per-tag greps.`,
    )
  }

  return newestInRange
}

// Newer CLIs stop calling RPCs directly, but customers still run older releases that do.
// Check the source tag first, then use the pinned floor when newer tags dropped direct .rpc( usage.
export function resolvePublishedCliRpcContract(
  sourceTag: string,
  runGit: GitRunner = defaultGitRunner,
): PublishedCliRpcContractResolution {
  let gitGrepCalls = 0
  const onGitGrep = () => {
    gitGrepCalls++
  }

  const floorTag = loadPublishedCliRpcFloorTag()
  if (comparePublishedCliTags(floorTag, sourceTag) > 0) {
    throw new Error(
      `Published CLI RPC floor tag ${floorTag} is newer than source tag ${sourceTag}. `
      + `Lower the floor or fix the latest published CLI tag before loading the contract.`,
    )
  }

  const sourceCalls = extractPublishedCliRpcCallsCountingGreps(sourceTag, runGit, onGitGrep)
  if (sourceCalls.length > 0) {
    return {
      rpcSourceTag: sourceTag,
      rpcCalls: sourceCalls,
      gitGrepCalls,
      backfill: {
        ...emptyPublishedCliContractBackfillStats(),
        isShallow: isGitRepositoryShallow(runGit),
        hasPromisor: hasGitPromisorRemote(runGit),
      },
    }
  }

  const intermediateTagCount = listIntermediatePublishedCliTagsBetween(floorTag, sourceTag, runGit).length
  const backfill = (isGitRepositoryShallow(runGit) || hasGitPromisorRemote(runGit) || intermediateTagCount > 0)
    ? backfillPublishedCliContractIfNeeded(floorTag, sourceTag, runGit)
    : {
        ...emptyPublishedCliContractBackfillStats(),
        isShallow: isGitRepositoryShallow(runGit),
        hasPromisor: hasGitPromisorRemote(runGit),
      }

  const floorResolution = resolvePublishedCliRpcContractAtFloor(
    floorTag,
    sourceTag,
    runGit,
    onGitGrep,
  {
    isShallow: backfill.isShallow,
    hasPromisor: backfill.hasPromisor,
  },
  )
  return { ...floorResolution, gitGrepCalls, backfill }
}

export function loadPublishedCliContract(
  runGit: GitRunner = defaultGitRunner,
  runNpm: NpmRunner = defaultNpmRunner,
  registryExists: RegistryCliVersionRunner = defaultRegistryCliVersionRunner,
): PublishedCliContractLoadResult {
  const startedAt = Date.now()
  let tagListingMs = 0
  let npmMs = 0
  let rpcResolutionMs = 0

  const tagStart = Date.now()
  const tag = resolveLatestPublishedCliTag(runGit)
  tagListingMs = Date.now() - tagStart

  const npmStart = Date.now()
  const npmVersion = resolvePublishedCliNpmInstallVersion(tag, runNpm, registryExists)
  npmMs = Date.now() - npmStart

  const rpcStart = Date.now()
  const sourceTag = resolvePublishedCliRpcSourceTag(tag, npmVersion, runGit)
  const { rpcSourceTag, rpcCalls, gitGrepCalls, backfill } = resolvePublishedCliRpcContract(sourceTag, runGit)
  rpcResolutionMs = Date.now() - rpcStart

  const result: PublishedCliContractLoadResult = {
    tag,
    npmVersion,
    rpcSourceTag,
    rpcCalls,
    gitGrepCalls,
    backfill,
    timingsMs: {
      tagListing: tagListingMs,
      npm: npmMs,
      rpcResolution: rpcResolutionMs,
      total: Date.now() - startedAt,
    },
  }

  console.info(
    `[published-cli-contract] tagListing=${tagListingMs}ms npm=${npmMs}ms `
    + `rpcResolution=${rpcResolutionMs}ms gitGrepCalls=${gitGrepCalls} `
    + `isShallow=${backfill.isShallow} backfillMs=${backfill.backfillMs} blobsFetched=${backfill.blobsFetched} `
    + `latestTag=${tag} npmVersion=${npmVersion} rpcSourceTag=${rpcSourceTag}`,
  )

  return result
}

export function formatPublishedCliRpcCall(call: PublishedCliRpcCall): string {
  if (call.argKeys === null)
    return `${call.name}(<dynamic>)`
  if (call.argKeys.length === 0)
    return `${call.name}()`
  return `${call.name}({ ${call.argKeys.join(', ')} })`
}

export function rpcCallMatchesOverload(
  call: PublishedCliRpcCall,
  argNames: string[] | null,
  defaultCount: number,
  argCount: number,
): boolean {
  if (call.argKeys === null)
    return true

  const names = argNames ?? []

  if (call.argKeys.length === 0)
    return argCount === 0 || defaultCount === argCount

  const provided = new Set(call.argKeys)
  if (!call.argKeys.every(key => names.includes(key)))
    return false

  const requiredNames = names.slice(0, Math.max(argCount - defaultCount, 0))
  return requiredNames.every(name => provided.has(name))
}
