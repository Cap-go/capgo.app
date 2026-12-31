import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'

export const GOTRUE_CLOUDFLARE_CONFIG_PATH = 'cloudflare_workers/gotrue/cloudflare.config.ts'
export const GOTRUE_SELFHOST_COMPOSE_PATH = 'selfhost/compose.yml'
export const GOTRUE_LOCAL_DB_COMPOSE_PATH = 'backend/local-db.compose.yml'

export interface GoTrueImageTarget {
  readonly path: string
  readonly versionPattern: RegExp
  readonly replacePattern: RegExp
  readonly removedLinePattern: RegExp
  readonly addedLinePattern: RegExp
  readonly description: string
}

export const GOTRUE_IMAGE_TARGETS: readonly GoTrueImageTarget[] = [
  {
    path: GOTRUE_CLOUDFLARE_CONFIG_PATH,
    versionPattern: /^[ \t]*image:\s*\{\s*reference:\s*'docker\.io\/supabase\/gotrue:(v\d+\.\d+\.\d+)'\s*\},?[ \t]*$/m,
    replacePattern: /^([ \t]*image:\s*\{\s*reference:\s*'docker\.io\/supabase\/gotrue:)v\d+\.\d+\.\d+('\s*\},?[ \t]*)$/m,
    removedLinePattern: /^-( *)image: \{ reference: 'docker\.io\/supabase\/gotrue:(v\d+\.\d+\.\d+)' \},$/,
    addedLinePattern: /^\+( *)image: \{ reference: 'docker\.io\/supabase\/gotrue:(v\d+\.\d+\.\d+)' \},$/,
    description: "image: { reference: 'docker.io/supabase/gotrue:vX.Y.Z' },",
  },
  {
    path: GOTRUE_SELFHOST_COMPOSE_PATH,
    versionPattern: /^[ \t]*image:\s*supabase\/gotrue:(v\d+\.\d+\.\d+)[ \t]*$/m,
    replacePattern: /^([ \t]*image:\s*supabase\/gotrue:)v\d+\.\d+\.\d+([ \t]*)$/m,
    removedLinePattern: /^-( *)image: supabase\/gotrue:(v\d+\.\d+\.\d+)$/,
    addedLinePattern: /^\+( *)image: supabase\/gotrue:(v\d+\.\d+\.\d+)$/,
    description: 'image: supabase/gotrue:vX.Y.Z',
  },
  {
    path: GOTRUE_LOCAL_DB_COMPOSE_PATH,
    versionPattern: /^[ \t]*image:\s*supabase\/gotrue:(v\d+\.\d+\.\d+)[ \t]*$/m,
    replacePattern: /^([ \t]*image:\s*supabase\/gotrue:)v\d+\.\d+\.\d+([ \t]*)$/m,
    removedLinePattern: /^-( *)image: supabase\/gotrue:(v\d+\.\d+\.\d+)$/,
    addedLinePattern: /^\+( *)image: supabase\/gotrue:(v\d+\.\d+\.\d+)$/,
    description: 'image: supabase/gotrue:vX.Y.Z',
  },
]

export const GOTRUE_UPGRADE_BRANCH = 'chore/upgrade-gotrue'
export const MANUAL_REVIEW_LABEL = 'manual-review'
export const MANUAL_REVIEW_PENDING_MARKER = '<!-- gotrue-manual-review-pending -->'
export const MANUAL_REVIEW_BOT_DRAFT_MARKER = '<!-- gotrue-manual-review-bot-draft -->'
export const GITHUB_COMPARE_MAX_FILES = 300

export type ManualReviewMarkerContext = Pick<
  UpgradePrBodyParams,
  'currentVersion' | 'targetVersion' | 'migrationFiles' | 'compareUnavailable'
>

export function manualReviewBodyMarker(params: ManualReviewMarkerContext): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({
      currentVersion: params.currentVersion,
      targetVersion: params.targetVersion,
      migrationFiles: [...params.migrationFiles].sort(),
      compareUnavailable: Boolean(params.compareUnavailable),
    }))
    .digest('hex')
    .slice(0, 12)
  return `<!-- gotrue-manual-review-required:${params.currentVersion}...${params.targetVersion}:${digest} -->`
}

export function autoUpgradeBodyMarker(currentVersion: string, targetVersion: string): string {
  return `<!-- gotrue-auto-upgrade-verified:${currentVersion}...${targetVersion} -->`
}

export function hasVerifiedUpgradeBodyMarker(
  prBody: string | null | undefined,
  fromVersion: string,
  toVersion: string,
): boolean {
  const body = prBody ?? ''
  if (body.includes(MANUAL_REVIEW_PENDING_MARKER))
    return false
  if (body.includes(autoUpgradeBodyMarker(fromVersion, toVersion)))
    return true
  const escapedPair = `${fromVersion}...${toVersion}`.replaceAll('.', '\\.')
  return new RegExp(`<!-- gotrue-manual-review-required:${escapedPair}:[0-9a-f]{12} -->`).test(body)
}

const SEMVER_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const OCI_INDEX_MEDIA_TYPE = 'application/vnd.oci.image.index.v1+json'
const DOCKER_MANIFEST_LIST_MEDIA_TYPE = 'application/vnd.docker.distribution.manifest.list.v2+json'
const GITHUB_API_BASE = 'https://api.github.com'
const FETCH_MAX_ATTEMPTS = 3
const MAX_RELEASE_PAGES = 10 // GitHub REST list-releases caps pagination at 1000 results (10 x 100).
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE'])

export interface Semver {
  major: number
  minor: number
  patch: number
  tag: string
}

export interface UpstreamRelease {
  tag_name: string
  draft: boolean
  prerelease: boolean
  html_url?: string
  published_at?: string | null
}

export interface UpgradeTarget {
  version: string
  semver: Semver
  isMajorUpgrade: boolean
  releaseUrl: string
  publishedAt: string | null
}

export interface UpgradePrBodyParams {
  currentVersion: string
  targetVersion: string
  isMajorUpgrade: boolean
  releaseUrl: string
  publishedAt: string | null
  migrationFiles: readonly string[]
  compareUnavailable?: boolean
}

export type RevalidationResult =
  | { action: 'apply', currentVersion: string, isMajorUpgrade: boolean }
  | { action: 'up_to_date' }

export function parseSemverTag(tag: string): Semver | null {
  const match = SEMVER_TAG_RE.exec(tag.trim())
  if (!match)
    return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    tag: tag.trim(),
  }
}

export function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major)
    return a.major - b.major
  if (a.minor !== b.minor)
    return a.minor - b.minor
  return a.patch - b.patch
}

export function isIdempotentMethod(method?: string): boolean {
  return IDEMPOTENT_METHODS.has((method ?? 'GET').toUpperCase())
}

export function nextLink(linkHeader: string | null): string | null {
  if (!linkHeader)
    return null
  const match = /<([^>]+)>;\s*rel="next"/.exec(linkHeader)
  return match ? match[1] : null
}

export function readGoTrueVersionFromFile(content: string, target: GoTrueImageTarget): string {
  const flags = target.versionPattern.flags.includes('g') ? target.versionPattern.flags : `${target.versionPattern.flags}g`
  const matches = [...content.matchAll(new RegExp(target.versionPattern.source, flags))]
  if (matches.length === 0)
    throw new Error(`Could not find "${target.description}" line in ${target.path}`)
  if (matches.length > 1)
    throw new Error(`Found multiple "${target.description}" lines in ${target.path}`)
  return matches[0][1]
}

export function replaceGoTrueVersionInFile(
  content: string,
  target: GoTrueImageTarget,
  nextVersion: string,
): string {
  if (!parseSemverTag(nextVersion))
    throw new Error(`Invalid GoTrue semver tag: ${nextVersion}`)
  const currentVersion = readGoTrueVersionFromFile(content, target)
  if (currentVersion === nextVersion)
    throw new Error(`${target.path} is already pinned to ${nextVersion}`)
  const updated = content.replace(target.replacePattern, `$1${nextVersion}$2`)
  if (updated === content)
    throw new Error(`Failed to replace GoTrue version in ${target.path}`)
  return updated
}

export function readPinnedGoTrueVersion(contentsByPath: Readonly<Record<string, string>>): string {
  let version: string | null = null
  for (const target of GOTRUE_IMAGE_TARGETS) {
    const content = contentsByPath[target.path]
    if (typeof content !== 'string')
      throw new Error(`Missing content for ${target.path}`)
    const fileVersion = readGoTrueVersionFromFile(content, target)
    if (version === null)
      version = fileVersion
    else if (fileVersion !== version)
      throw new Error(`Mismatched GoTrue versions: ${GOTRUE_IMAGE_TARGETS[0].path} is ${version}, ${target.path} is ${fileVersion}`)
  }
  return version!
}

function readLocalTargetContents(): Record<string, string> {
  const contents: Record<string, string> = {}
  for (const target of GOTRUE_IMAGE_TARGETS)
    contents[target.path] = readFileSync(resolve(target.path), 'utf8')
  return contents
}

export function selectUpgradeTarget(
  currentVersion: string,
  releases: readonly UpstreamRelease[],
): UpgradeTarget | null {
  const current = parseSemverTag(currentVersion)
  if (!current)
    throw new Error(`Invalid current GoTrue version: ${currentVersion}`)

  const candidates: Array<{ release: UpstreamRelease, semver: Semver }> = []
  for (const release of releases) {
    if (release.draft || release.prerelease)
      continue
    const semver = parseSemverTag(release.tag_name)
    if (!semver)
      continue
    if (compareSemver(semver, current) <= 0)
      continue
    candidates.push({ release, semver })
  }

  if (candidates.length === 0)
    return null

  const sameMajor = candidates
    .filter(c => c.semver.major === current.major)
    .sort((a, b) => compareSemver(b.semver, a.semver))
  const chosen = sameMajor[0] ?? candidates.sort((a, b) => compareSemver(b.semver, a.semver))[0]

  return {
    version: chosen.semver.tag,
    semver: chosen.semver,
    isMajorUpgrade: chosen.semver.major !== current.major,
    releaseUrl: chosen.release.html_url || `https://github.com/supabase/auth/releases/tag/${chosen.semver.tag}`,
    publishedAt: chosen.release.published_at ?? null,
  }
}

export function resolveExplicitUpgradeTarget(
  currentVersion: string,
  targetVersion: string,
  releases: readonly UpstreamRelease[],
): UpgradeTarget | null {
  const current = parseSemverTag(currentVersion)
  if (!current)
    throw new Error(`Invalid current GoTrue version: ${currentVersion}`)
  const target = parseSemverTag(targetVersion)
  if (!target)
    throw new Error(`Invalid --target-version: ${targetVersion} (expected vX.Y.Z)`)
  if (compareSemver(target, current) <= 0)
    return null

  const matching = releases.find(r => r.tag_name === target.tag && !r.draft && !r.prerelease)
  if (!matching)
    throw new Error(`Target version ${target.tag} is not a published, non-prerelease supabase/auth release`)

  return {
    version: target.tag,
    semver: target,
    isMajorUpgrade: target.major !== current.major,
    releaseUrl: matching.html_url || `https://github.com/supabase/auth/releases/tag/${target.tag}`,
    publishedAt: matching.published_at ?? null,
  }
}

export function revalidateTargetAgainstBase(fetchedVersion: string, target: UpgradeTarget): RevalidationResult {
  const fetched = parseSemverTag(fetchedVersion)
  if (!fetched)
    throw new Error(`Invalid fetched GoTrue version: ${fetchedVersion}`)
  if (compareSemver(target.semver, fetched) <= 0)
    return { action: 'up_to_date' }
  return {
    action: 'apply',
    currentVersion: fetched.tag,
    isMajorUpgrade: target.semver.major !== fetched.major,
  }
}

export function hasLinuxAmd64Manifest(mediaType: string | null, body: unknown): boolean {
  const normalizedType = (mediaType ?? '').split(';')[0].trim().toLowerCase()
  const bodyRecord = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  const effectiveType = normalizedType || (typeof bodyRecord?.mediaType === 'string' ? bodyRecord.mediaType.toLowerCase() : '')

  if (effectiveType !== OCI_INDEX_MEDIA_TYPE && effectiveType !== DOCKER_MANIFEST_LIST_MEDIA_TYPE)
    return false

  const manifests = bodyRecord?.manifests
  if (!Array.isArray(manifests))
    return false

  return manifests.some((entry) => {
    if (!entry || typeof entry !== 'object')
      return false
    const platform = (entry as Record<string, unknown>).platform
    if (!platform || typeof platform !== 'object')
      return false
    const record = platform as Record<string, unknown>
    return record.os === 'linux' && record.architecture === 'amd64'
  })
}

export function extractMigrationFiles(files: readonly { filename: string }[]): string[] {
  return files
    .map(file => file.filename)
    .filter(name => /^migrations\//.test(name))
    .sort()
}

export function parseUpstreamMigrationCompare(
  data: { files?: Array<{ filename: string }> } | null | undefined,
): { files: string[], unavailable: boolean } {
  if (!data || !Array.isArray(data.files))
    return { files: [], unavailable: true }
  const migrationFiles = extractMigrationFiles(data.files)
  if (data.files.length >= GITHUB_COMPARE_MAX_FILES)
    return { files: migrationFiles, unavailable: true }
  return { files: migrationFiles, unavailable: false }
}

export function isPrBranchUpToDateWithBase(params: {
  mergeable: boolean | null
  mergeableState: string
  behindBy: number
}): boolean {
  return params.mergeable !== false
    && params.mergeableState !== 'dirty'
    && params.mergeableState !== 'behind'
    && params.behindBy === 0
}

export function requiresManualReview(params: Pick<UpgradePrBodyParams, 'isMajorUpgrade' | 'migrationFiles' | 'compareUnavailable'>): boolean {
  return params.isMajorUpgrade || params.migrationFiles.length > 0 || Boolean(params.compareUnavailable)
}

export interface ManualReviewReconcilePlan {
  applyLabel: boolean
  markReady: boolean
}

export function toPendingManualReviewBody(prBody: string, options: { botDraft?: boolean } = {}): string {
  const markerRe = /<!-- gotrue-(?:manual-review-required(?::[^>]+)?|auto-upgrade-verified:[^>]+) -->/
  const markers = options.botDraft
    ? `${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`
    : MANUAL_REVIEW_PENDING_MARKER
  if (markerRe.test(prBody))
    return prBody.replace(markerRe, markers)
  return `${prBody}\n\n${markers}`
}

export function planExistingPrManualReview(params: {
  needsManualReview: boolean
  markerContext: ManualReviewMarkerContext
  existingBody: string | null | undefined
  isDraft: boolean
  hasDraftTransitionHistory?: boolean
}): ManualReviewReconcilePlan {
  const body = params.existingBody ?? ''
  const hasPendingMarker = body.includes(MANUAL_REVIEW_PENDING_MARKER)
  const hasBotDraftMarker = body.includes(MANUAL_REVIEW_BOT_DRAFT_MARKER)
  const hasCompletedMarker = body.includes(manualReviewBodyMarker(params.markerContext))
  const canRecoverBotDraft = params.isDraft && hasBotDraftMarker && params.hasDraftTransitionHistory === false

  if (!params.needsManualReview) {
    return {
      applyLabel: false,
      markReady: canRecoverBotDraft,
    }
  }

  return {
    applyLabel: hasPendingMarker || hasBotDraftMarker || !hasCompletedMarker,
    markReady: canRecoverBotDraft,
  }
}

export function buildUpgradePrBody(params: UpgradePrBodyParams): string {
  const compareUrl = `https://github.com/supabase/auth/compare/${params.currentVersion}...${params.targetVersion}`
  const publishedLine = params.publishedAt ? `\n- **Published:** ${params.publishedAt}` : ''

  let migrationSection: string
  if (params.compareUnavailable) {
    const partialList = params.migrationFiles.length > 0
      ? `\n\nMigrations detected in the partial file list:\n${params.migrationFiles.map(file => `- \`${file}\``).join('\n')}`
      : ''
    migrationSection = `Upstream file comparison was unavailable or truncated (GitHub Compare API caps diffs at ${GITHUB_COMPARE_MAX_FILES} files); inspect the compare link above before overriding checks.${partialList}`
  }
  else if (params.migrationFiles.length === 0) {
    migrationSection = 'None.'
  }
  else {
    migrationSection = params.migrationFiles.map(file => `- \`${file}\``).join('\n')
  }

  let mergePolicy: string
  if (params.isMajorUpgrade) {
    mergePolicy = 'Major version upgrade: **auto-merge is disabled**. Review upstream breaking changes and merge manually.'
  }
  else if (requiresManualReview(params)) {
    mergePolicy = 'Same-major upgrade with upstream SQL migrations or unavailable/truncated comparison: labeled `manual-review` to pause auto-merge until `auth_cf` schema changes are reviewed. Remove the `manual-review` label to allow `.github/workflows/upgrade_gotrue.yml` (`automerge` job) to squash-merge automatically once mandatory workflows (`Run tests`, `Self-host end-to-end`, `Self-host images`, and `DeepSec` when configured) and all other reported checks succeed (except CodeQL `neutral` from `github-advanced-security` and `Supabase Preview` `skipped` from `supabase`).'
  }
  else {
    mergePolicy = 'Same-major upgrade: `.github/workflows/upgrade_gotrue.yml` (`automerge` job) will squash-merge automatically once mandatory workflows (`Run tests` including Cloudflare Workers and Playwright E2E, `Self-host end-to-end`, `Self-host images`, and `DeepSec` when configured) and all other reported checks and commit statuses succeed, except narrow merge-gate allowances (CodeQL `neutral` from `github-advanced-security`, `Supabase Preview` `skipped` from `supabase`). Full readiness (including opt-out labels `DO NOT MERGE`, `do-not-merge`, `hold`, `manual-review`, reviews, checks, and base SHA) is re-checked immediately before merge; apply holds while CI is running since GitHub enforces only `head.sha` atomically at merge time.'
  }

  const bodyMarker = requiresManualReview(params)
    ? manualReviewBodyMarker(params)
    : autoUpgradeBodyMarker(params.currentVersion, params.targetVersion)

  const pinnedFiles = GOTRUE_IMAGE_TARGETS.map(target => `\`${target.path}\``).join(', ')

  return [
    `Upgrades stock GoTrue across ${pinnedFiles} from \`${params.currentVersion}\` to \`${params.targetVersion}\`.`,
    '',
    `- **Release:** [${params.targetVersion}](${params.releaseUrl})${publishedLine}`,
    `- **Compare:** [${params.currentVersion}...${params.targetVersion}](${compareUrl})`,
    `- **Docker Hub:** verified \`supabase/gotrue:${params.targetVersion}\` publishes a \`linux/amd64\` manifest`,
    '',
    '### Upstream SQL migrations',
    '',
    migrationSection,
    '',
    '### Merge policy',
    '',
    mergePolicy,
    '',
    'Merging this PR triggers `Bump version` -> `build_and_deploy.yml` -> `deploy_gotrue_worker` only (`scripts/deploy-scope.ts`).',
    '',
    bodyMarker,
  ].join('\n')
}

function writeOutput(entries: Record<string, string>): void {
  const outputPath = process.env.GITHUB_OUTPUT
  if (!outputPath)
    return
  const lines = Object.entries(entries).map(([key, value]) => `${key}=${value}`).join('\n')
  appendFileSync(outputPath, `${lines}\n`)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

async function fetchWithRetry(url: string, init: RequestInit = {}): Promise<Response> {
  const maxAttempts = isIdempotentMethod(init.method) ? FETCH_MAX_ATTEMPTS : 1
  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, init)
      if (response.status >= 500 && attempt < maxAttempts) {
        await sleep(1000 * attempt)
        continue
      }
      return response
    }
    catch (error) {
      lastError = error
      if (attempt === maxAttempts)
        throw error
      await sleep(1000 * attempt)
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Failed to fetch ${url}`)
}

function githubHeaders(token?: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'capgo-gotrue-upgrader',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function fetchUpstreamReleases(token?: string): Promise<UpstreamRelease[]> {
  const releases: UpstreamRelease[] = []
  let url: string | null = `${GITHUB_API_BASE}/repos/supabase/auth/releases?per_page=100`
  for (let page = 0; url && page < MAX_RELEASE_PAGES; page++) {
    const response = await fetchWithRetry(url, {
      headers: githubHeaders(token),
    })
    if (!response.ok)
      throw new Error(`Failed to fetch supabase/auth releases: HTTP ${response.status} ${await response.text()}`)
    const batch = (await response.json()) as UpstreamRelease[]
    releases.push(...batch)
    url = nextLink(response.headers.get('link'))
  }
  return releases
}

async function checkDockerHubLinuxAmd64(version: string): Promise<boolean> {
  const tokenResponse = await fetchWithRetry(
    'https://auth.docker.io/token?service=registry.docker.io&scope=repository:supabase/gotrue:pull',
  )
  if (!tokenResponse.ok)
    throw new Error(`Failed to obtain Docker Hub pull token: HTTP ${tokenResponse.status}`)
  const tokenBody = (await tokenResponse.json()) as { token?: string }
  if (!tokenBody.token)
    throw new Error('Docker Hub token response did not include a token')

  const manifestResponse = await fetchWithRetry(
    `https://registry-1.docker.io/v2/supabase/gotrue/manifests/${encodeURIComponent(version)}`,
    {
      headers: {
        Authorization: `Bearer ${tokenBody.token}`,
        Accept: `${OCI_INDEX_MEDIA_TYPE}, ${DOCKER_MANIFEST_LIST_MEDIA_TYPE}`,
      },
    },
  )
  if (manifestResponse.status === 404)
    return false
  if (!manifestResponse.ok)
    throw new Error(`Failed to fetch Docker Hub manifest for ${version}: HTTP ${manifestResponse.status}`)
  const body = (await manifestResponse.json()) as unknown
  return hasLinuxAmd64Manifest(manifestResponse.headers.get('content-type'), body)
}

async function fetchUpstreamMigrations(
  currentVersion: string,
  targetVersion: string,
  token?: string,
): Promise<{ files: string[], unavailable: boolean }> {
  try {
    const response = await fetchWithRetry(
      `${GITHUB_API_BASE}/repos/supabase/auth/compare/${encodeURIComponent(currentVersion)}...${encodeURIComponent(targetVersion)}`,
      { headers: githubHeaders(token) },
    )
    if (!response.ok)
      return { files: [], unavailable: true }
    const data = (await response.json()) as { files?: Array<{ filename: string }> }
    return parseUpstreamMigrationCompare(data)
  }
  catch {
    return { files: [], unavailable: true }
  }
}

interface PullRequestSummary {
  number: number
  node_id: string
  draft: boolean
  title: string
  body?: string | null
  html_url?: string
  head: { sha: string }
  mergeable: boolean | null
  mergeable_state: string
}

async function findOpenUpgradePr(repo: string, base: string, token: string): Promise<PullRequestSummary | null> {
  const [owner] = repo.split('/')
  const url = `${GITHUB_API_BASE}/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${GOTRUE_UPGRADE_BRANCH}`)}&base=${encodeURIComponent(base)}`
  const response = await fetchWithRetry(url, { headers: githubHeaders(token) })
  if (!response.ok)
    throw new Error(`Failed to list open upgrade PRs: HTTP ${response.status} ${await response.text()}`)
  const prs = (await response.json()) as PullRequestSummary[]
  if (prs.length === 0)
    return null
  const detailResponse = await fetchWithRetry(`${GITHUB_API_BASE}/repos/${repo}/pulls/${prs[0].number}`, {
    headers: githubHeaders(token),
  })
  if (!detailResponse.ok)
    throw new Error(`Failed to fetch PR #${prs[0].number}: HTTP ${detailResponse.status} ${await detailResponse.text()}`)
  return (await detailResponse.json()) as PullRequestSummary
}

export async function fetchBranchBehindBy(repo: string, base: string, headSha: string, token: string): Promise<number> {
  const response = await fetchWithRetry(
    `${GITHUB_API_BASE}/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(headSha)}`,
    { headers: githubHeaders(token) },
  )
  if (!response.ok)
    throw new Error(`Failed to compare ${base}...${headSha}: HTTP ${response.status} ${await response.text()}`)
  const data = (await response.json()) as { behind_by?: unknown }
  if (typeof data.behind_by !== 'number' || !Number.isInteger(data.behind_by) || data.behind_by < 0)
    throw new Error(`Unexpected compare payload for ${base}...${headSha}: missing behind_by`)
  return data.behind_by
}

export function assertManualReviewLabelApplied(payload: unknown, prNumber: number): void {
  if (!Array.isArray(payload))
    throw new Error(`Unexpected label response for PR #${prNumber}: expected array`)
  const applied = payload.some((entry) => {
    if (!entry || typeof entry !== 'object')
      return false
    const name = (entry as { name?: unknown }).name
    return typeof name === 'string' && name.trim().toLowerCase() === MANUAL_REVIEW_LABEL
  })
  if (!applied)
    throw new Error(`GitHub did not confirm "${MANUAL_REVIEW_LABEL}" label on PR #${prNumber}`)
}

async function ensureRepositoryManualReviewLabel(repo: string, token: string): Promise<void> {
  const labelUrl = `${GITHUB_API_BASE}/repos/${repo}/labels/${encodeURIComponent(MANUAL_REVIEW_LABEL)}`
  const getResponse = await fetchWithRetry(labelUrl, { headers: githubHeaders(token) })
  if (getResponse.ok)
    return
  if (getResponse.status !== 404)
    throw new Error(`Failed to check repository label "${MANUAL_REVIEW_LABEL}": HTTP ${getResponse.status} ${await getResponse.text()}`)

  const createResponse = await fetch(`${GITHUB_API_BASE}/repos/${repo}/labels`, {
    method: 'POST',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: MANUAL_REVIEW_LABEL,
      color: 'd93f0b',
      description: 'Pause GoTrue auto-merge until schema or major changes are reviewed',
    }),
  })
  if (createResponse.ok)
    return
  if (createResponse.status === 422) {
    const verifyResponse = await fetchWithRetry(labelUrl, { headers: githubHeaders(token) })
    if (verifyResponse.ok)
      return
  }
  throw new Error(`Failed to create repository label "${MANUAL_REVIEW_LABEL}": HTTP ${createResponse.status} ${await createResponse.text()}`)
}

export async function ensureManualReviewLabel(repo: string, prNumber: number, token: string): Promise<void> {
  await ensureRepositoryManualReviewLabel(repo, token)
  const response = await fetch(`${GITHUB_API_BASE}/repos/${repo}/issues/${prNumber}/labels`, {
    method: 'POST',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ labels: [MANUAL_REVIEW_LABEL] }),
  })
  if (!response.ok)
    throw new Error(`Failed to add ${MANUAL_REVIEW_LABEL} label to PR #${prNumber}: HTTP ${response.status} ${await response.text()}`)
  const payload = (await response.json()) as unknown
  assertManualReviewLabelApplied(payload, prNumber)
}

export function parseDraftTransitionHistoryResponse(payload: unknown, nodeId: string): boolean {
  const record = (payload && typeof payload === 'object' ? payload : null) as {
    data?: { node?: { timelineItems?: { nodes?: unknown } } | null }
    errors?: Array<{ message?: string }>
  } | null
  if (record?.errors?.length)
    throw new Error(`Failed to inspect draft history for PR ${nodeId}: ${record.errors.map(e => e.message ?? 'unknown error').join('; ')}`)
  const nodes = record?.data?.node?.timelineItems?.nodes
  if (!Array.isArray(nodes))
    throw new Error(`Unexpected draft history payload for PR ${nodeId}`)
  return nodes.length > 0
}

async function hasDraftTransitionHistory(nodeId: string, token: string): Promise<boolean> {
  const response = await fetchWithRetry(`${GITHUB_API_BASE}/graphql`, {
    method: 'POST',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: 'query($id: ID!) { node(id: $id) { ... on PullRequest { timelineItems(first: 1, itemTypes: [READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, CONVERTED_FROM_DRAFT_EVENT]) { nodes { __typename } } } } }',
      variables: { id: nodeId },
    }),
  })
  if (!response.ok)
    throw new Error(`Failed to inspect draft history for PR ${nodeId}: HTTP ${response.status} ${await response.text()}`)
  return parseDraftTransitionHistoryResponse(await response.json(), nodeId)
}

export async function lookupBotDraftTransitionHistory(
  pr: Pick<PullRequestSummary, 'node_id' | 'draft' | 'body'>,
  token: string,
): Promise<boolean | undefined> {
  if (!pr.draft || !(pr.body ?? '').includes(MANUAL_REVIEW_BOT_DRAFT_MARKER))
    return undefined
  return hasDraftTransitionHistory(pr.node_id, token)
}

async function markPullRequestReadyForReview(nodeId: string, token: string): Promise<void> {
  const response = await fetch(`${GITHUB_API_BASE}/graphql`, {
    method: 'POST',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
      variables: { id: nodeId },
    }),
  })
  if (!response.ok)
    throw new Error(`Failed to mark PR ${nodeId} ready for review: HTTP ${response.status} ${await response.text()}`)
  const payload = (await response.json()) as {
    data?: { markPullRequestReadyForReview?: { pullRequest?: { isDraft?: boolean } } }
    errors?: Array<{ message?: string }>
  }
  if (payload.errors?.length)
    throw new Error(`Failed to mark PR ${nodeId} ready for review: ${payload.errors.map(e => e.message ?? 'unknown error').join('; ')}`)
  if (payload.data?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false)
    throw new Error(`PR ${nodeId} remained a draft after markPullRequestReadyForReview`)
}

async function updateUpgradePr(
  repo: string,
  prNumber: number,
  title: string,
  body: string,
  token: string,
): Promise<void> {
  const patchResponse = await fetchWithRetry(`${GITHUB_API_BASE}/repos/${repo}/pulls/${prNumber}`, {
    method: 'PATCH',
    headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, body }),
  })
  if (!patchResponse.ok)
    throw new Error(`Failed to update PR #${prNumber}: HTTP ${patchResponse.status} ${await patchResponse.text()}`)
}

/**
 * Applies the manual-review label, un-drafts a bot-created draft, and writes the finalized body, in that order.
 *
 * The body keeps the pending and bot-draft markers until GitHub confirms the ready transition. Without them a
 * later run would treat an interrupted bot draft as a deliberate human draft and never mark it ready.
 */
export async function finalizeUpgradePr(params: {
  repo: string
  // `title` and `body` are what GitHub currently stores, so unchanged metadata is never rewritten.
  pr: { number: number, node_id: string, title: string, body?: string | null }
  plan: ManualReviewReconcilePlan
  title: string
  body: string
  token: string
}): Promise<{ updatedMetadata: boolean }> {
  const { repo, pr, plan, title, body, token } = params
  let storedTitle = pr.title
  let storedBody = pr.body ?? ''
  let updatedMetadata = false
  const storeMetadata = async (nextBody: string) => {
    if (storedTitle === title && storedBody === nextBody)
      return
    await updateUpgradePr(repo, pr.number, title, nextBody, token)
    storedTitle = title
    storedBody = nextBody
    updatedMetadata = true
  }

  if (plan.applyLabel)
    await ensureManualReviewLabel(repo, pr.number, token)
  if (plan.markReady) {
    await storeMetadata(toPendingManualReviewBody(body, { botDraft: true }))
    await markPullRequestReadyForReview(pr.node_id, token)
  }
  await storeMetadata(body)
  return { updatedMetadata }
}

export function decodeGitHubContentsResponse(
  status: number,
  body: unknown,
  path: string,
  ref: string,
): string | null {
  if (status === 404)
    return null
  if (status < 200 || status >= 300)
    throw new Error(`Failed to read ${path} at ${ref}: HTTP ${status}`)
  const payload = (body && typeof body === 'object' ? body : null) as { content?: unknown, encoding?: unknown } | null
  if (payload?.encoding !== 'base64' || typeof payload.content !== 'string')
    throw new Error(`Unexpected contents payload for ${path} at ${ref}`)
  return globalThis.atob(payload.content.replace(/\s+/g, ''))
}

async function readFileAtRef(repo: string, path: string, ref: string, token: string): Promise<string | null> {
  const response = await fetchWithRetry(
    `${GITHUB_API_BASE}/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
    { headers: githubHeaders(token) },
  )
  if (response.status === 404)
    return null
  const body = response.ok ? await response.json() : null
  return decodeGitHubContentsResponse(response.status, body, path, ref)
}

async function readPrGoTrueVersion(repo: string, ref: string, token: string): Promise<string | null> {
  const entries = await Promise.all(
    GOTRUE_IMAGE_TARGETS.map(async target => [target.path, await readFileAtRef(repo, target.path, ref, token)] as const),
  )
  const contentsByPath: Record<string, string> = {}
  for (const [path, content] of entries) {
    if (content === null)
      return null
    contentsByPath[path] = content
  }
  try {
    return readPinnedGoTrueVersion(contentsByPath)
  }
  catch {
    return null
  }
}

function runGit(args: string[], extraEnv: Record<string, string> = {}): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function gitAuthEnv(token: string): Record<string, string> {
  const encoded = globalThis.btoa(`x-access-token:${token}`)
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${encoded}`,
  }
}

interface CliArgs {
  dryRun: boolean
  targetVersion: string | null
  repo: string
  base: string
}

function parseArgs(argv: string[]): CliArgs {
  let dryRun = false
  let targetVersion: string | null = null
  let repo = process.env.GITHUB_REPOSITORY ?? 'Cap-go/capgo.app'
  let base = 'main'

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      dryRun = true
    }
    else if (arg === '--target-version') {
      targetVersion = argv[++i] ?? null
      if (!targetVersion)
        throw new Error('--target-version requires a value')
    }
    else if (arg === '--repo') {
      repo = argv[++i] ?? ''
      if (!repo || !repo.includes('/'))
        throw new Error('--repo must be owner/name')
    }
    else if (arg === '--base') {
      base = argv[++i] ?? ''
      if (!base)
        throw new Error('--base requires a value')
    }
    else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (targetVersion && !parseSemverTag(targetVersion))
    throw new Error(`Invalid --target-version: ${targetVersion} (expected vX.Y.Z)`)

  return { dryRun, targetVersion, repo, base }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const token = process.env.GH_TOKEN
  if (!args.dryRun && !token)
    throw new Error('GH_TOKEN is required when not running with --dry-run')

  const localContents = readLocalTargetContents()
  const currentVersion = readPinnedGoTrueVersion(localContents)

  const releases = await fetchUpstreamReleases(token)
  const target = args.targetVersion
    ? resolveExplicitUpgradeTarget(currentVersion, args.targetVersion, releases)
    : selectUpgradeTarget(currentVersion, releases)

  if (!target) {
    console.log(args.targetVersion
      ? `Target ${args.targetVersion} is not newer than current ${currentVersion}.`
      : `GoTrue is already up to date at ${currentVersion}.`)
    writeOutput({ action: 'up_to_date', current_version: currentVersion })
    return
  }

  const hasAmd64 = await checkDockerHubLinuxAmd64(target.version)
  if (!hasAmd64) {
    console.log(`Waiting for Docker Hub linux/amd64 manifest for supabase/gotrue:${target.version}.`)
    writeOutput({ action: 'waiting_for_image', current_version: currentVersion, target_version: target.version })
    return
  }

  let migrationResult = await fetchUpstreamMigrations(currentVersion, target.version, token)

  if (args.dryRun) {
    console.log(JSON.stringify({
      currentVersion,
      targetVersion: target.version,
      isMajorUpgrade: target.isMajorUpgrade,
      migrationFiles: migrationResult.files,
      compareUnavailable: migrationResult.unavailable,
      dockerHubLinuxAmd64: true,
    }, null, 2))
    writeOutput({ action: 'dry_run', current_version: currentVersion, target_version: target.version })
    return
  }

  const expectedTitle = target.isMajorUpgrade
    ? `chore(auth): upgrade GoTrue to ${target.version} (manual review)`
    : `chore(auth): upgrade GoTrue to ${target.version}`
  const expectedBody = buildUpgradePrBody({
    currentVersion,
    targetVersion: target.version,
    isMajorUpgrade: target.isMajorUpgrade,
    releaseUrl: target.releaseUrl,
    publishedAt: target.publishedAt,
    migrationFiles: migrationResult.files,
    compareUnavailable: migrationResult.unavailable,
  })

  const authEnv = gitAuthEnv(token!)
  const existingPr = await findOpenUpgradePr(args.repo, args.base, token!)
  if (existingPr) {
    const prVersion = await readPrGoTrueVersion(args.repo, existingPr.head.sha, token!)
    if (prVersion === target.version) {
      const behindBy = await fetchBranchBehindBy(args.repo, args.base, existingPr.head.sha, token!)
      if (isPrBranchUpToDateWithBase({ mergeable: existingPr.mergeable, mergeableState: existingPr.mergeable_state, behindBy })) {
        const expectedManualReview = requiresManualReview({
          isMajorUpgrade: target.isMajorUpgrade,
          migrationFiles: migrationResult.files,
          compareUnavailable: migrationResult.unavailable,
        })
        const draftTransitionHistory = await lookupBotDraftTransitionHistory(existingPr, token!)
        const plan = planExistingPrManualReview({
          needsManualReview: expectedManualReview,
          markerContext: {
            currentVersion,
            targetVersion: target.version,
            migrationFiles: migrationResult.files,
            compareUnavailable: migrationResult.unavailable,
          },
          existingBody: existingPr.body,
          isDraft: existingPr.draft,
          hasDraftTransitionHistory: draftTransitionHistory,
        })
        const { updatedMetadata } = await finalizeUpgradePr({
          repo: args.repo,
          pr: existingPr,
          plan,
          title: expectedTitle,
          body: expectedBody,
          token: token!,
        })
        if (updatedMetadata) {
          console.log(`Reconciled PR #${existingPr.number} metadata for ${target.version} without pushing.`)
        }
        else if (plan.applyLabel || plan.markReady) {
          console.log(`Reconciled PR #${existingPr.number} manual-review gate for ${target.version} without pushing.`)
        }
        else {
          console.log(`Open PR #${existingPr.number} already targets ${target.version} and is not conflicted; leaving branch untouched.`)
        }
        writeOutput({ action: 'existing_pr', pr_number: String(existingPr.number), target_version: target.version })
        return
      }
    }
  }

  runGit(['fetch', 'origin', args.base], authEnv)
  runGit(['checkout', '-B', GOTRUE_UPGRADE_BRANCH, 'FETCH_HEAD'])

  // Re-read after fetching origin/<base> so a concurrent upgrade on main can never be downgraded.
  const fetchedContents = readLocalTargetContents()
  const fetchedVersion = readPinnedGoTrueVersion(fetchedContents)
  const revalidated = revalidateTargetAgainstBase(fetchedVersion, target)
  if (revalidated.action === 'up_to_date') {
    console.log(`Base branch ${args.base} already advanced to ${fetchedVersion}; skipping ${target.version}.`)
    writeOutput({ action: 'up_to_date', current_version: fetchedVersion })
    return
  }

  if (revalidated.currentVersion !== currentVersion)
    migrationResult = await fetchUpstreamMigrations(revalidated.currentVersion, target.version, token)

  const commitTitle = revalidated.isMajorUpgrade
    ? `chore(auth): upgrade GoTrue to ${target.version} (manual review)`
    : `chore(auth): upgrade GoTrue to ${target.version}`
  const prBody = buildUpgradePrBody({
    currentVersion: revalidated.currentVersion,
    targetVersion: target.version,
    isMajorUpgrade: revalidated.isMajorUpgrade,
    releaseUrl: target.releaseUrl,
    publishedAt: target.publishedAt,
    migrationFiles: migrationResult.files,
    compareUnavailable: migrationResult.unavailable,
  })

  const needsManualReview = requiresManualReview({
    isMajorUpgrade: revalidated.isMajorUpgrade,
    migrationFiles: migrationResult.files,
    compareUnavailable: migrationResult.unavailable,
  })
  const existingDraftTransitionHistory = existingPr
    ? await lookupBotDraftTransitionHistory(existingPr, token!)
    : undefined
  const existingPlan = existingPr
    ? planExistingPrManualReview({
        needsManualReview,
        markerContext: {
          currentVersion: revalidated.currentVersion,
          targetVersion: target.version,
          migrationFiles: migrationResult.files,
          compareUnavailable: migrationResult.unavailable,
        },
        existingBody: existingPr.body,
        isDraft: existingPr.draft,
        hasDraftTransitionHistory: existingDraftTransitionHistory,
      })
    : null
  let storedMetadata = { title: existingPr?.title ?? '', body: existingPr?.body }
  if (existingPr && existingPlan?.applyLabel) {
    await ensureManualReviewLabel(args.repo, existingPr.number, token!)
    const pendingBody = toPendingManualReviewBody(prBody, { botDraft: existingPlan.markReady })
    await updateUpgradePr(args.repo, existingPr.number, commitTitle, pendingBody, token!)
    storedMetadata = { title: commitTitle, body: pendingBody }
  }

  for (const targetFile of GOTRUE_IMAGE_TARGETS)
    writeFileSync(resolve(targetFile.path), replaceGoTrueVersionInFile(fetchedContents[targetFile.path], targetFile, target.version))
  runGit(['config', 'user.name', 'capgo-bot'])
  runGit(['config', 'user.email', 'bot@capgo.app'])
  runGit(['add', ...GOTRUE_IMAGE_TARGETS.map(targetFile => targetFile.path)])
  runGit(['commit', '-m', commitTitle])
  runGit(['push', '--force', 'origin', `HEAD:refs/heads/${GOTRUE_UPGRADE_BRANCH}`], authEnv)

  if (existingPr && existingPlan) {
    await finalizeUpgradePr({
      repo: args.repo,
      pr: { number: existingPr.number, node_id: existingPr.node_id, ...storedMetadata },
      plan: existingPlan,
      title: commitTitle,
      body: prBody,
      token: token!,
    })
    console.log(`Updated PR #${existingPr.number} to ${target.version}.`)
    writeOutput({ action: 'pr_updated', pr_number: String(existingPr.number), target_version: target.version })
    return
  }

  const createBody = needsManualReview ? toPendingManualReviewBody(prBody, { botDraft: true }) : prBody
  let createResponse: Response | null = null
  let createError: unknown = null
  try {
    createResponse = await fetchWithRetry(`${GITHUB_API_BASE}/repos/${args.repo}/pulls`, {
      method: 'POST',
      headers: { ...githubHeaders(token!), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: commitTitle,
        head: GOTRUE_UPGRADE_BRANCH,
        base: args.base,
        body: createBody,
        draft: needsManualReview,
      }),
    })
  }
  catch (error) {
    createError = error
  }

  if (createResponse?.ok) {
    const created = (await createResponse.json()) as { number: number, node_id: string, draft?: boolean, html_url: string }
    await finalizeUpgradePr({
      repo: args.repo,
      pr: { number: created.number, node_id: created.node_id, title: commitTitle, body: createBody },
      plan: { applyLabel: needsManualReview, markReady: needsManualReview && created.draft !== false },
      title: commitTitle,
      body: prBody,
      token: token!,
    })
    console.log(`Opened PR #${created.number} (${created.html_url}) for ${target.version}.`)
    writeOutput({ action: 'pr_opened', pr_number: String(created.number), target_version: target.version })
    return
  }

  if (!createResponse || createResponse.status === 422 || createResponse.status >= 500) {
    const reconciled = await findOpenUpgradePr(args.repo, args.base, token!).catch(() => null)
    if (reconciled) {
      const reconciledDraftTransitionHistory = await lookupBotDraftTransitionHistory(reconciled, token!)
      const reconcilePlan = planExistingPrManualReview({
        needsManualReview,
        markerContext: {
          currentVersion: revalidated.currentVersion,
          targetVersion: target.version,
          migrationFiles: migrationResult.files,
          compareUnavailable: migrationResult.unavailable,
        },
        existingBody: reconciled.body,
        isDraft: reconciled.draft,
        hasDraftTransitionHistory: reconciledDraftTransitionHistory,
      })
      await finalizeUpgradePr({
        repo: args.repo,
        pr: reconciled,
        plan: reconcilePlan,
        title: commitTitle,
        body: prBody,
        token: token!,
      })
      console.log(`Reconciled PR #${reconciled.number} for ${target.version}.`)
      writeOutput({ action: 'pr_opened', pr_number: String(reconciled.number), target_version: target.version })
      return
    }
  }

  if (createError)
    throw createError instanceof Error ? createError : new Error(String(createError))
  throw new Error(`Failed to create PR: HTTP ${createResponse!.status} ${await createResponse!.text()}`)
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
