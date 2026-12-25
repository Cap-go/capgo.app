import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  type AutoMergeInput,
  buildAutoMergeInput,
  DEEPSEC_WORKFLOW_PATH,
  evaluateAutoMergeReadiness,
  findMatchingDeepSecRuns,
  type GitHubPr,
  isOptOutLabel,
  OPT_OUT_LABELS,
  parseWorkflowRunJobCount,
  REQUIRED_WORKFLOW_JOBS,
  validateGoTrueUpgradeDiff,
} from '../scripts/automerge-gotrue-pr.ts'
import {
  assertManualReviewLabelApplied,
  autoUpgradeBodyMarker,
  buildUpgradePrBody,
  compareSemver,
  decodeGitHubContentsResponse,
  ensureManualReviewLabel,
  extractMigrationFiles,
  fetchBranchBehindBy,
  finalizeUpgradePr,
  GITHUB_COMPARE_MAX_FILES,
  GOTRUE_CLOUDFLARE_CONFIG_PATH,
  GOTRUE_IMAGE_TARGETS,
  GOTRUE_LOCAL_DB_COMPOSE_PATH,
  GOTRUE_SELFHOST_COMPOSE_PATH,
  GOTRUE_UPGRADE_BRANCH,
  hasLinuxAmd64Manifest,
  hasVerifiedUpgradeBodyMarker,
  isIdempotentMethod,
  isPrBranchUpToDateWithBase,
  lookupBotDraftTransitionHistory,
  MANUAL_REVIEW_BOT_DRAFT_MARKER,
  MANUAL_REVIEW_LABEL,
  MANUAL_REVIEW_PENDING_MARKER,
  manualReviewBodyMarker,
  nextLink,
  parseDraftTransitionHistoryResponse,
  parseSemverTag,
  parseUpstreamMigrationCompare,
  planExistingPrManualReview,
  readGoTrueVersionFromFile,
  readPinnedGoTrueVersion,
  replaceGoTrueVersionInFile,
  requiresManualReview,
  resolveExplicitUpgradeTarget,
  revalidateTargetAgainstBase,
  selectUpgradeTarget,
  toPendingManualReviewBody,
  type UpstreamRelease,
} from '../scripts/upgrade-gotrue.ts'

// Independent list so removing a job from REQUIRED_WORKFLOW_JOBS fails tests instead of weakening the gate silently.
const EXPECTED_REQUIRED_WORKFLOW_JOBS = {
  '.github/workflows/tests.yml': [
    'Lint, typecheck, and dead code',
    'Run unit tests (shard 1/2)',
    'Run unit tests (shard 2/2)',
    'Local Postgres provision, pgTAP, SQL lint and SQL tests',
    'Run Cloudflare Workers tests (shard 1/2)',
    'Run Cloudflare Workers tests (shard 2/2)',
    'Run Playwright E2E tests (shard 1/3)',
    'Run Playwright E2E tests (shard 2/3)',
    'Run Playwright E2E tests (shard 3/3)',
    'Record release test result',
  ],
  '.github/workflows/selfhost_e2e.yml': [
    'Compose stack end to end (amd64)',
  ],
  '.github/workflows/selfhost_images.yml': [
    'capgo-setup applies migrations (amd64)',
  ],
} as const

const SAMPLE_FILES: Record<string, string> = {
  [GOTRUE_CLOUDFLARE_CONFIG_PATH]: [
    'const container = defineContainer({',
    "  name: 'capgo_gotrue-prod-gotrue',",
    "  image: { reference: 'docker.io/supabase/gotrue:v2.200.0' },",
    "  instanceType: 'basic',",
    '})',
    '',
  ].join('\n'),
  [GOTRUE_SELFHOST_COMPOSE_PATH]: [
    '  auth:',
    '    <<: *restart',
    '    image: supabase/gotrue:v2.200.0',
    '    depends_on:',
    '',
  ].join('\n'),
  [GOTRUE_LOCAL_DB_COMPOSE_PATH]: [
    '  auth:',
    '    profiles: [auth]',
    '    image: supabase/gotrue:v2.200.0',
    '    depends_on:',
    '',
  ].join('\n'),
}

function validPatchFor(path: string, fromVersion: string, toVersion: string): string {
  if (path === GOTRUE_CLOUDFLARE_CONFIG_PATH) {
    return [
      '@@ -1,5 +1,5 @@',
      "   name: 'capgo_gotrue-prod-gotrue',",
      `-  image: { reference: 'docker.io/supabase/gotrue:${fromVersion}' },`,
      `+  image: { reference: 'docker.io/supabase/gotrue:${toVersion}' },`,
      "   instanceType: 'basic',",
    ].join('\n')
  }
  return [
    '@@ -1,4 +1,4 @@',
    '   auth:',
    `-    image: supabase/gotrue:${fromVersion}`,
    `+    image: supabase/gotrue:${toVersion}`,
    '     depends_on:',
  ].join('\n')
}

function validUpgradeFiles(fromVersion: string, toVersion: string) {
  return GOTRUE_IMAGE_TARGETS.map(target => ({
    filename: target.path,
    status: 'modified',
    additions: 1,
    deletions: 1,
    patch: validPatchFor(target.path, fromVersion, toVersion),
  }))
}

function makeReadyInput(overrides: Partial<AutoMergeInput> = {}): AutoMergeInput {
  const prNumber = overrides.prNumber ?? 42
  const baseRef = overrides.baseRef ?? 'main'
  const baseSha = overrides.baseSha ?? 'base1234567890'
  const headSha = overrides.headSha ?? 'head4567890123'
  const baseRepoFullName = overrides.baseRepoFullName ?? 'Cap-go/capgo.app'
  const matchingPrRef = [{ number: prNumber, baseRef, baseSha, headSha }]

  const workflowRuns = [
    ...Object.entries(EXPECTED_REQUIRED_WORKFLOW_JOBS).map(([path, jobs], index) => ({
      id: index + 1,
      path,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      headSha,
      headRepositoryFullName: baseRepoFullName,
      jobs: jobs.map(name => ({ name, status: 'completed', conclusion: 'success' })),
      pullRequests: matchingPrRef,
    })),
    {
      id: 80,
      path: DEEPSEC_WORKFLOW_PATH,
      event: 'pull_request_target',
      status: 'completed',
      conclusion: 'success',
      headSha,
      headRepositoryFullName: baseRepoFullName,
      pullRequests: matchingPrRef,
    },
  ]

  return {
    prNumber,
    baseSha,
    headSha,
    prBody: autoUpgradeBodyMarker('v2.200.0', 'v2.200.1'),
    baseBehindBy: 0,
    state: 'open',
    draft: false,
    baseRef,
    headRef: GOTRUE_UPGRADE_BRANCH,
    baseRepoFullName,
    headRepoFullName: baseRepoFullName,
    labels: [],
    mergeable: true,
    mergeableState: 'clean',
    files: validUpgradeFiles('v2.200.0', 'v2.200.1'),
    reviews: [],
    requestedReviewers: [],
    requestedTeams: [],
    workflowRuns,
    deepSecWorkflowPresent: true,
    checkRuns: [
      { id: 100, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success' },
      { id: 101, name: 'cubic · AI code reviewer', appSlug: 'cubic-dev-ai', status: 'completed', conclusion: 'success' },
    ],
    commitStatuses: [],
    commitStatusSummary: { state: 'pending', totalCount: 0 },
    ...overrides,
  }
}

describe('upgrade-gotrue helpers', () => {
  it('parses and compares strict semver tags', () => {
    const v200 = parseSemverTag('v2.200.0')
    const v2001 = parseSemverTag('v2.200.1')
    const v201 = parseSemverTag('v2.201.0')
    const v300 = parseSemverTag('v3.0.0')

    expect(v200).toEqual({ major: 2, minor: 200, patch: 0, tag: 'v2.200.0' })
    expect(parseSemverTag('2.200.0')).toBeNull()
    expect(parseSemverTag('v2.200.0-rc.1')).toBeNull()
    expect(parseSemverTag('v02.200.0')).toBeNull()
    expect(parseSemverTag('v2.200')).toBeNull()

    expect(compareSemver(v200!, v200!)).toBe(0)
    expect(compareSemver(v2001!, v200!)).toBeGreaterThan(0)
    expect(compareSemver(v201!, v2001!)).toBeGreaterThan(0)
    expect(compareSemver(v300!, v201!)).toBeGreaterThan(0)
  })

  it('distinguishes idempotent HTTP methods, parses Link rel="next", and strictly decodes contents responses', () => {
    expect(isIdempotentMethod()).toBe(true)
    expect(isIdempotentMethod('GET')).toBe(true)
    expect(isIdempotentMethod('PUT')).toBe(true)
    expect(isIdempotentMethod('PATCH')).toBe(true)
    expect(isIdempotentMethod('POST')).toBe(false)
    expect(isIdempotentMethod('post')).toBe(false)

    expect(nextLink('<https://api.github.com/repos/supabase/auth/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repos/supabase/auth/releases?per_page=100&page=4>; rel="last"'))
      .toBe('https://api.github.com/repos/supabase/auth/releases?per_page=100&page=2')
    expect(nextLink('<https://api.github.com/repos/supabase/auth/releases?per_page=100&page=1>; rel="prev"')).toBeNull()
    expect(nextLink(null)).toBeNull()

    expect(decodeGitHubContentsResponse(200, { encoding: 'base64', content: globalThis.btoa('image: supabase/gotrue:v2.200.0\n') }, GOTRUE_SELFHOST_COMPOSE_PATH, 'abc')).toBe('image: supabase/gotrue:v2.200.0\n')
    expect(decodeGitHubContentsResponse(404, null, GOTRUE_SELFHOST_COMPOSE_PATH, 'abc')).toBeNull()
    expect(() => decodeGitHubContentsResponse(500, null, GOTRUE_SELFHOST_COMPOSE_PATH, 'abc')).toThrow(/HTTP 500/)
    expect(() => decodeGitHubContentsResponse(403, null, GOTRUE_SELFHOST_COMPOSE_PATH, 'abc')).toThrow(/HTTP 403/)
    expect(() => decodeGitHubContentsResponse(200, { encoding: 'none', content: 'x' }, GOTRUE_SELFHOST_COMPOSE_PATH, 'abc')).toThrow(/Unexpected contents payload/)
  })

  it('reads and replaces only the pinned stock GoTrue tag across all three files while preserving other lines and CRLF endings', () => {
    expect(readPinnedGoTrueVersion(SAMPLE_FILES)).toBe('v2.200.0')

    for (const target of GOTRUE_IMAGE_TARGETS) {
      const content = SAMPLE_FILES[target.path]
      expect(readGoTrueVersionFromFile(content, target)).toBe('v2.200.0')
      const updated = replaceGoTrueVersionInFile(content, target, 'v2.200.1')
      expect(updated).toBe(content.replace('v2.200.0', 'v2.200.1'))

      const crlf = content.replace(/\n/g, '\r\n')
      expect(replaceGoTrueVersionInFile(crlf, target, 'v2.201.0')).toBe(
        crlf.replace('v2.200.0', 'v2.201.0'),
      )

      expect(() => readGoTrueVersionFromFile('image: alpine:3.20\n', target)).toThrow()
      expect(() => readGoTrueVersionFromFile(`${content}${content}`, target)).toThrow(/multiple/)
      expect(() => replaceGoTrueVersionInFile(content, target, 'v2.200.0')).toThrow()
      expect(() => replaceGoTrueVersionInFile(content, target, 'v2.200.0-beta.1')).toThrow()
    }

    expect(() => readPinnedGoTrueVersion({
      ...SAMPLE_FILES,
      [GOTRUE_LOCAL_DB_COMPOSE_PATH]: SAMPLE_FILES[GOTRUE_LOCAL_DB_COMPOSE_PATH].replace('v2.200.0', 'v2.200.1'),
    })).toThrow(/Mismatched GoTrue versions/)

    expect(() => readPinnedGoTrueVersion({
      [GOTRUE_CLOUDFLARE_CONFIG_PATH]: SAMPLE_FILES[GOTRUE_CLOUDFLARE_CONFIG_PATH],
      [GOTRUE_SELFHOST_COMPOSE_PATH]: SAMPLE_FILES[GOTRUE_SELFHOST_COMPOSE_PATH],
    })).toThrow(/Missing content/)
  })

  it('selects upgrades cleanly, preferring same-major over next major and ignoring drafts/prereleases', () => {
    const releases: UpstreamRelease[] = [
      { tag_name: 'v2.200.0', draft: false, prerelease: false },
      { tag_name: 'v2.200.1', draft: true, prerelease: false },
      { tag_name: 'v2.201.0-rc.1', draft: false, prerelease: true },
      { tag_name: 'v3.0.0', draft: false, prerelease: false },
      { tag_name: 'v2.200.2', draft: false, prerelease: false, published_at: '2026-12-23T00:00:00Z' },
      { tag_name: 'v2.201.0', draft: false, prerelease: false, published_at: '2026-12-24T00:00:00Z' },
      { tag_name: 'not-a-tag', draft: false, prerelease: false },
    ]

    expect(selectUpgradeTarget('v2.200.0', releases)).toEqual({
      version: 'v2.201.0',
      semver: { major: 2, minor: 201, patch: 0, tag: 'v2.201.0' },
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.201.0',
      publishedAt: '2026-12-24T00:00:00Z',
    })

    expect(selectUpgradeTarget('v2.201.0', releases)).toEqual({
      version: 'v3.0.0',
      semver: { major: 3, minor: 0, patch: 0, tag: 'v3.0.0' },
      isMajorUpgrade: true,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v3.0.0',
      publishedAt: null,
    })

    expect(selectUpgradeTarget('v3.0.0', releases)).toBeNull()
  })

  it('requires explicit --target-version to be a published, non-prerelease upstream release', () => {
    const releases: UpstreamRelease[] = [
      { tag_name: 'v2.200.1', draft: true, prerelease: false },
      { tag_name: 'v2.200.2', draft: false, prerelease: true },
      { tag_name: 'v2.201.0', draft: false, prerelease: false, published_at: '2026-12-24T00:00:00Z' },
      { tag_name: 'v3.0.0', draft: false, prerelease: false },
    ]

    expect(resolveExplicitUpgradeTarget('v2.200.0', 'v2.200.0', releases)).toBeNull()
    expect(resolveExplicitUpgradeTarget('v2.200.0', 'v2.199.9', releases)).toBeNull()
    expect(() => resolveExplicitUpgradeTarget('v2.200.0', 'v2.200.1', releases)).toThrow(/published, non-prerelease/)
    expect(() => resolveExplicitUpgradeTarget('v2.200.0', 'v2.200.2', releases)).toThrow(/published, non-prerelease/)
    expect(() => resolveExplicitUpgradeTarget('v2.200.0', 'v2.209.0', releases)).toThrow(/published, non-prerelease/)
    expect(resolveExplicitUpgradeTarget('v2.200.0', 'v2.201.0', releases)?.isMajorUpgrade).toBe(false)
    expect(resolveExplicitUpgradeTarget('v2.200.0', 'v3.0.0', releases)?.isMajorUpgrade).toBe(true)
  })

  it('revalidates target against fetched base branch to prevent downgrades', () => {
    const target = {
      version: 'v2.201.0',
      semver: parseSemverTag('v2.201.0')!,
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.201.0',
      publishedAt: null,
    }
    expect(revalidateTargetAgainstBase('v2.201.0', target)).toEqual({ action: 'up_to_date' })
    expect(revalidateTargetAgainstBase('v2.202.0', target)).toEqual({ action: 'up_to_date' })
    expect(revalidateTargetAgainstBase('v2.200.5', target)).toEqual({
      action: 'apply',
      currentVersion: 'v2.200.5',
      isMajorUpgrade: false,
    })
    expect(revalidateTargetAgainstBase('v1.99.0', target)).toEqual({
      action: 'apply',
      currentVersion: 'v1.99.0',
      isMajorUpgrade: true,
    })
  })

  it('accepts only OCI index or Docker manifest list containing linux/amd64', () => {
    expect(hasLinuxAmd64Manifest('application/vnd.oci.image.index.v1+json', {
      manifests: [
        { platform: { os: 'linux', architecture: 'arm64' } },
        { platform: { os: 'linux', architecture: 'amd64' } },
      ],
    })).toBe(true)

    expect(hasLinuxAmd64Manifest('application/vnd.docker.distribution.manifest.list.v2+json; charset=utf-8', {
      manifests: [{ platform: { os: 'linux', architecture: 'amd64' } }],
    })).toBe(true)

    expect(hasLinuxAmd64Manifest('application/vnd.oci.image.index.v1+json', {
      manifests: [{ platform: { os: 'linux', architecture: 'arm64' } }],
    })).toBe(false)

    expect(hasLinuxAmd64Manifest('application/vnd.docker.distribution.manifest.v2+json', {
      manifests: [{ platform: { os: 'linux', architecture: 'amd64' } }],
    })).toBe(false)

    expect(hasLinuxAmd64Manifest(null, 'invalid')).toBe(false)
  })

  it('extracts sorted upstream SQL migration files and builds accurate PR bodies', () => {
    const migrations = extractMigrationFiles([
      { filename: 'internal/api/auth.go' },
      { filename: 'migrations/20261220_add_index.up.sql' },
      { filename: 'migrations/20261219_init.up.sql' },
      { filename: 'README.md' },
    ])
    expect(migrations).toEqual([
      'migrations/20261219_init.up.sql',
      'migrations/20261220_add_index.up.sql',
    ])

    const minorBody = buildUpgradePrBody({
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.200.1',
      publishedAt: '2026-12-23T00:00:00Z',
      migrationFiles: [],
    })
    expect(minorBody).toContain('v2.200.0...v2.200.1')
    expect(minorBody).toContain(GOTRUE_CLOUDFLARE_CONFIG_PATH)
    expect(minorBody).toContain(GOTRUE_SELFHOST_COMPOSE_PATH)
    expect(minorBody).toContain(GOTRUE_LOCAL_DB_COMPOSE_PATH)
    expect(minorBody).toContain('None.')
    expect(minorBody).toContain('.github/workflows/upgrade_gotrue.yml')
    expect(minorBody).toContain('squash-merge automatically')
    const minorMarker = manualReviewBodyMarker({
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: [],
    })
    const minorAutoMarker = autoUpgradeBodyMarker('v2.200.0', 'v2.200.1')
    expect(minorBody).toContain('Supabase Preview')
    expect(minorBody).toContain('github-advanced-security')
    expect(minorBody).toContain(minorAutoMarker)
    expect(minorBody).not.toContain(minorMarker)
    expect(minorBody).not.toContain(MANUAL_REVIEW_PENDING_MARKER)

    const pendingMinorBody = toPendingManualReviewBody(minorBody)
    expect(pendingMinorBody).toBe(minorBody.replace(minorAutoMarker, MANUAL_REVIEW_PENDING_MARKER))
    expect(pendingMinorBody).toContain(MANUAL_REVIEW_PENDING_MARKER)
    expect(pendingMinorBody).not.toContain(minorAutoMarker)

    expect(hasVerifiedUpgradeBodyMarker(minorBody, 'v2.200.0', 'v2.200.1')).toBe(true)
    expect(hasVerifiedUpgradeBodyMarker(minorBody, 'v2.200.0', 'v2.200.2')).toBe(false)
    expect(hasVerifiedUpgradeBodyMarker('', 'v2.200.0', 'v2.200.1')).toBe(false)
    expect(hasVerifiedUpgradeBodyMarker(pendingMinorBody, 'v2.200.0', 'v2.200.1')).toBe(false)

    const migrationContext = {
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: migrations,
    }
    const migrationMarker = manualReviewBodyMarker(migrationContext)
    const migrationBody = buildUpgradePrBody({
      ...migrationContext,
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.200.1',
      publishedAt: '2026-12-23T00:00:00Z',
    })
    expect(migrationBody).toContain('migrations/20261219_init.up.sql')
    expect(migrationBody).toContain('labeled `manual-review`')
    expect(migrationBody).toContain(migrationMarker)
    expect(migrationBody).not.toContain(MANUAL_REVIEW_PENDING_MARKER)
    expect(hasVerifiedUpgradeBodyMarker(migrationBody, 'v2.200.0', 'v2.200.1')).toBe(true)
    expect(hasVerifiedUpgradeBodyMarker(migrationBody, 'v2.200.0', 'v2.200.2')).toBe(false)

    const pendingMigrationBody = toPendingManualReviewBody(migrationBody)
    expect(pendingMigrationBody).toBe(migrationBody.replace(migrationMarker, MANUAL_REVIEW_PENDING_MARKER))
    expect(pendingMigrationBody).toContain('migrations/20261219_init.up.sql')
    expect(pendingMigrationBody).toContain('labeled `manual-review`')
    expect(pendingMigrationBody).toContain(MANUAL_REVIEW_PENDING_MARKER)
    expect(pendingMigrationBody).not.toContain(migrationMarker)

    const compareUnavailableContext = {
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: ['migrations/20261224_idx.up.sql'],
      compareUnavailable: true,
    }
    const compareUnavailableMarker = manualReviewBodyMarker(compareUnavailableContext)
    const compareUnavailableBody = buildUpgradePrBody({
      ...compareUnavailableContext,
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.200.1',
      publishedAt: '2026-12-23T00:00:00Z',
    })
    expect(compareUnavailableBody).toContain(`${GITHUB_COMPARE_MAX_FILES} files`)
    expect(compareUnavailableBody).toContain('migrations/20261224_idx.up.sql')
    expect(compareUnavailableBody).toContain(compareUnavailableMarker)
    expect(compareUnavailableBody).not.toContain(MANUAL_REVIEW_PENDING_MARKER)

    expect(requiresManualReview({ isMajorUpgrade: false, migrationFiles: [] })).toBe(false)
    expect(requiresManualReview({ isMajorUpgrade: false, migrationFiles: migrations })).toBe(true)
    expect(requiresManualReview({ isMajorUpgrade: false, migrationFiles: [], compareUnavailable: true })).toBe(true)
    expect(requiresManualReview({ isMajorUpgrade: true, migrationFiles: [] })).toBe(true)

    const majorContext = {
      currentVersion: 'v2.200.0',
      targetVersion: 'v3.0.0',
      migrationFiles: [],
    }
    const majorBody = buildUpgradePrBody({
      ...majorContext,
      isMajorUpgrade: true,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v3.0.0',
      publishedAt: null,
    })
    expect(majorBody).toContain('auto-merge is disabled')
    expect(majorBody).toContain('None.')
    expect(majorBody).toContain(manualReviewBodyMarker(majorContext))
    expect(majorBody).not.toContain(MANUAL_REVIEW_PENDING_MARKER)
  })

  it('treats missing or capped GitHub compare responses as unavailable and detects stale-base PRs', () => {
    expect(parseUpstreamMigrationCompare(null)).toEqual({ files: [], unavailable: true })
    expect(parseUpstreamMigrationCompare({})).toEqual({ files: [], unavailable: true })

    const underCapFiles = Array.from({ length: GITHUB_COMPARE_MAX_FILES - 1 }, (_, i) => ({ filename: `internal/file_${i}.go` }))
    expect(parseUpstreamMigrationCompare({ files: underCapFiles })).toEqual({ files: [], unavailable: false })

    const atCapFiles = Array.from({ length: GITHUB_COMPARE_MAX_FILES }, (_, i) => ({ filename: `internal/file_${i}.go` }))
    expect(parseUpstreamMigrationCompare({ files: atCapFiles })).toEqual({ files: [], unavailable: true })

    const atCapWithMigration = [...atCapFiles.slice(0, -1), { filename: 'migrations/20261224_idx.up.sql' }]
    expect(parseUpstreamMigrationCompare({ files: atCapWithMigration })).toEqual({
      files: ['migrations/20261224_idx.up.sql'],
      unavailable: true,
    })

    expect(isPrBranchUpToDateWithBase({ mergeable: true, mergeableState: 'clean', behindBy: 0 })).toBe(true)
    expect(isPrBranchUpToDateWithBase({ mergeable: null, mergeableState: 'unknown', behindBy: 0 })).toBe(true)
    expect(isPrBranchUpToDateWithBase({ mergeable: true, mergeableState: 'clean', behindBy: 1 })).toBe(false)
    expect(isPrBranchUpToDateWithBase({ mergeable: true, mergeableState: 'unstable', behindBy: 2 })).toBe(false)
    expect(isPrBranchUpToDateWithBase({ mergeable: false, mergeableState: 'dirty', behindBy: 0 })).toBe(false)
    expect(isPrBranchUpToDateWithBase({ mergeable: true, mergeableState: 'behind', behindBy: 0 })).toBe(false)
  })

  it('plans fail-closed manual-review reconciliation while preserving deliberate maintainer overrides', () => {
    const context = {
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: ['migrations/20261219_init.up.sql'],
      compareUnavailable: false,
    }
    const marker = manualReviewBodyMarker(context)

    // Marker is deterministic across migration ordering and changes whenever any context field changes.
    expect(manualReviewBodyMarker({
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: ['migrations/b.sql', 'migrations/a.sql'],
      compareUnavailable: false,
    })).toBe(manualReviewBodyMarker({
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: ['migrations/a.sql', 'migrations/b.sql'],
      compareUnavailable: false,
    }))
    expect(manualReviewBodyMarker({ ...context, currentVersion: 'v2.199.0' })).not.toBe(marker)
    expect(manualReviewBodyMarker({ ...context, targetVersion: 'v2.200.2' })).not.toBe(marker)
    expect(manualReviewBodyMarker({ ...context, migrationFiles: [...context.migrationFiles, 'migrations/20261220_extra.up.sql'] })).not.toBe(marker)
    expect(manualReviewBodyMarker({ ...context, compareUnavailable: true })).not.toBe(marker)

    // Legacy body without marker + needsManualReview -> apply label before updating body.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: 'Old body without marker',
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // Completed marker for the exact same context + non-draft -> preserve deliberate maintainer label removal.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${marker}`,
      isDraft: false,
    })).toEqual({ applyLabel: false, markReady: false })

    // Completed marker for the exact same context + draft -> preserve human draft conversion.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${marker}`,
      isDraft: true,
    })).toEqual({ applyLabel: false, markReady: false })

    // Pending marker alone + draft -> apply label, do NOT un-draft a human draft without bot-draft marker.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}`,
      isDraft: true,
    })).toEqual({ applyLabel: true, markReady: false })

    // Bot-draft marker + draft + zero prior draft transitions -> recover interrupted bot draft creation.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
      hasDraftTransitionHistory: false,
    })).toEqual({ applyLabel: true, markReady: true })

    // Bot-draft marker + draft + prior draft transition -> never override a maintainer draft hold.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
      hasDraftTransitionHistory: true,
    })).toEqual({ applyLabel: true, markReady: false })

    // Bot-draft marker + draft + unknown transition history -> fail closed (do not un-draft).
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
    })).toEqual({ applyLabel: true, markReady: false })

    // Pending marker + non-draft -> finish pending body after ready transition.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}`,
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // Completed marker for an older target version -> re-apply label for the new upgrade version.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: context,
      existingBody: `Body\n\n${manualReviewBodyMarker({ ...context, targetVersion: 'v2.200.0' })}`,
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // Base version changed for the same target -> re-apply label because the migration range changed.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: { ...context, currentVersion: 'v2.199.0' },
      existingBody: `Body\n\n${marker}`,
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // Migration set changed for the same base/target -> re-apply label for the new migrations.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: { ...context, migrationFiles: [...context.migrationFiles, 'migrations/20261220_extra.up.sql'] },
      existingBody: `Body\n\n${marker}`,
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // compareUnavailable flipped -> re-apply label because compare completeness changed.
    expect(planExistingPrManualReview({
      needsManualReview: true,
      markerContext: { ...context, compareUnavailable: true },
      existingBody: `Body\n\n${marker}`,
      isDraft: false,
    })).toEqual({ applyLabel: true, markReady: false })

    // No manual review needed + human draft without bot-draft marker -> never un-draft.
    expect(planExistingPrManualReview({
      needsManualReview: false,
      markerContext: { ...context, migrationFiles: [] },
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}`,
      isDraft: true,
    })).toEqual({ applyLabel: false, markReady: false })

    // No manual review needed + bot draft with zero prior transitions -> recover draft once cleared.
    expect(planExistingPrManualReview({
      needsManualReview: false,
      markerContext: { ...context, migrationFiles: [] },
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
      hasDraftTransitionHistory: false,
    })).toEqual({ applyLabel: false, markReady: true })

    // No manual review needed + bot draft with prior transition or unknown history -> do not un-draft.
    expect(planExistingPrManualReview({
      needsManualReview: false,
      markerContext: { ...context, migrationFiles: [] },
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
      hasDraftTransitionHistory: true,
    })).toEqual({ applyLabel: false, markReady: false })
    expect(planExistingPrManualReview({
      needsManualReview: false,
      markerContext: { ...context, migrationFiles: [] },
      existingBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}`,
      isDraft: true,
    })).toEqual({ applyLabel: false, markReady: false })

    // Draft transition history parser strictly inspects nodes (never totalCount) and rejects errors/invalid shapes.
    expect(parseDraftTransitionHistoryResponse({ data: { node: { timelineItems: { nodes: [] } } } }, 'PR_1')).toBe(false)
    expect(parseDraftTransitionHistoryResponse({ data: { node: { timelineItems: { nodes: [{ __typename: 'ReadyForReviewEvent' }] } } } }, 'PR_1')).toBe(true)
    expect(parseDraftTransitionHistoryResponse({ data: { node: { timelineItems: { nodes: [{ __typename: 'ConvertToDraftEvent' }] } } } }, 'PR_1')).toBe(true)
    expect(() => parseDraftTransitionHistoryResponse({ errors: [{ message: 'boom' }] }, 'PR_1')).toThrow(/boom/)
    expect(() => parseDraftTransitionHistoryResponse({ data: { node: { timelineItems: {} } } }, 'PR_1')).toThrow(/Unexpected draft history payload/)

    // Confirmation rejects missing/empty/invalid label payloads.
    expect(() => assertManualReviewLabelApplied([], 42)).toThrow(/manual-review/)
    expect(() => assertManualReviewLabelApplied([{ name: 'bug' }], 42)).toThrow(/manual-review/)
    expect(() => assertManualReviewLabelApplied({}, 42)).toThrow(/expected array/)
    expect(() => assertManualReviewLabelApplied([{ name: MANUAL_REVIEW_LABEL }], 42)).not.toThrow()

    const upgradeSource = readFileSync(resolve(import.meta.dirname, '../scripts/upgrade-gotrue.ts'), 'utf8')
    expect(upgradeSource).toContain('draft: needsManualReview')
    expect(upgradeSource).toContain('const createBody = needsManualReview ? toPendingManualReviewBody(prBody, { botDraft: true }) : prBody')
    expect(upgradeSource).toContain('fetchBranchBehindBy(args.repo, args.base, existingPr.head.sha, token!)')
    expect(upgradeSource).toContain('isPrBranchUpToDateWithBase(')

    const existingApplyBeforeIndex = upgradeSource.indexOf('if (existingPr && existingPlan?.applyLabel) {\n    await ensureManualReviewLabel')
    const pushIndex = upgradeSource.indexOf("runGit(['push', '--force'")
    expect(existingApplyBeforeIndex).toBeGreaterThan(-1)
    expect(pushIndex).toBeGreaterThan(existingApplyBeforeIndex)

    expect(upgradeSource).toContain('READY_FOR_REVIEW_EVENT')
    expect(upgradeSource).toContain('CONVERT_TO_DRAFT_EVENT')
    expect(upgradeSource).toContain('CONVERTED_FROM_DRAFT_EVENT')

    // Every draft-to-ready path goes through finalizeUpgradePr, whose ordering is covered below. Nothing in
    // main() may un-draft a PR directly, and every recovery lookup checks the draft-transition timeline.
    const mainSource = upgradeSource.slice(upgradeSource.indexOf('async function main()'))
    expect(mainSource).not.toContain('markPullRequestReadyForReview(')
    expect(mainSource.match(/await finalizeUpgradePr\(\{/g)).toHaveLength(4)
    expect(mainSource.match(/await lookupBotDraftTransitionHistory\(/g)).toHaveLength(3)
  })

  describe('draft-to-ready recovery', () => {
    const context = {
      currentVersion: 'v2.200.0',
      targetVersion: 'v2.200.1',
      migrationFiles: ['migrations/20261219_init.up.sql'],
      compareUnavailable: false,
    }
    const title = 'chore(auth): upgrade GoTrue to v2.200.1'
    const buildBody = (migrationFiles: string[]) => buildUpgradePrBody({
      ...context,
      migrationFiles,
      isMajorUpgrade: false,
      releaseUrl: 'https://github.com/supabase/auth/releases/tag/v2.200.1',
      publishedAt: null,
    })
    const finalBody = buildBody(context.migrationFiles)
    const botDraftBody = toPendingManualReviewBody(finalBody, { botDraft: true })

    // Fake GitHub PR. `fail` makes one kind of call fail without changing the stored PR.
    function createFakePr(initial: { draft: boolean, body: string }) {
      const state = {
        ...initial,
        title,
        fail: null as 'label' | 'ready' | 'finalize' | null,
        timelineFail: false,
        timelineEvents: [] as Array<{ __typename: string }>,
        calls: [] as string[],
      }
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
      const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (method === 'GET' && url.endsWith('/labels/manual-review'))
          return json({ name: MANUAL_REVIEW_LABEL })
        if (method === 'POST' && url.endsWith('/issues/42/labels')) {
          state.calls.push('label')
          return state.fail === 'label' ? json({}, 403) : json([{ name: MANUAL_REVIEW_LABEL }])
        }
        if (method === 'PATCH' && url.endsWith('/pulls/42')) {
          const patch = JSON.parse(String(init?.body)) as { title: string, body: string }
          const recoverable = patch.body.includes(MANUAL_REVIEW_BOT_DRAFT_MARKER)
          state.calls.push(recoverable ? 'recoverable-body' : 'final-body')
          if (state.fail === 'finalize' && !recoverable)
            return json({}, 403)
          Object.assign(state, patch)
          return json({})
        }
        if (method === 'POST' && url.endsWith('/graphql')) {
          const gql = JSON.parse(String(init?.body)) as { query: string }
          if (gql.query.includes('timelineItems')) {
            if (state.timelineFail)
              return json({ error: 'timeline unavailable' }, 500)
            return json({ data: { node: { timelineItems: { nodes: state.timelineEvents } } } })
          }
          state.calls.push('ready')
          if (state.fail === 'ready')
            return json({ errors: [{ message: 'ready failed' }] })
          state.draft = false
          state.timelineEvents.push({ __typename: 'ReadyForReviewEvent' })
          return json({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } })
        }
        throw new Error(`Unexpected request: ${method} ${url}`)
      }) as typeof fetch

      function convertToDraft() {
        state.draft = true
        state.timelineEvents.push({ __typename: 'ConvertToDraftEvent' })
      }

      // One upgrade run against the PR as GitHub stores it now.
      async function run(migrationFiles = context.migrationFiles) {
        state.calls = []
        const originalFetch = globalThis.fetch
        globalThis.fetch = fakeFetch
        try {
          const hasDraftTransitionHistory = await lookupBotDraftTransitionHistory(
            { node_id: 'PR_42', draft: state.draft, body: state.body },
            'test-token',
          )
          return await finalizeUpgradePr({
            repo: 'Cap-go/capgo.app',
            pr: { number: 42, node_id: 'PR_42', title: state.title, body: state.body },
            plan: planExistingPrManualReview({
              needsManualReview: migrationFiles.length > 0,
              markerContext: { ...context, migrationFiles },
              existingBody: state.body,
              isDraft: state.draft,
              hasDraftTransitionHistory,
            }),
            title,
            body: buildBody(migrationFiles),
            token: 'test-token',
          })
        }
        finally {
          globalThis.fetch = originalFetch
        }
      }
      return { state, run, convertToDraft }
    }

    it('finalizes the body only after the ready transition succeeds', async () => {
      const { state, run } = createFakePr({ draft: true, body: botDraftBody })
      await run()
      expect(state.calls).toEqual(['label', 'ready', 'final-body'])
      expect(state).toMatchObject({ draft: false, body: finalBody })

      // A finalized PR is left alone, so a maintainer can remove the label or convert it back to draft.
      await expect(run()).resolves.toEqual({ updatedMetadata: false })
      expect(state.calls).toEqual([])
      state.draft = true
      await run()
      expect(state.calls).toEqual([])
      expect(state.draft).toBe(true)
    })

    it('keeps the bot-draft marker when the ready transition fails, then retries and finalizes', async () => {
      // Stale metadata forces a body write before the ready transition.
      const { state, run } = createFakePr({ draft: true, body: `Old body\n\n${MANUAL_REVIEW_BOT_DRAFT_MARKER}` })
      state.fail = 'ready'
      await expect(run()).rejects.toThrow(/ready failed/)
      expect(state.calls).toEqual(['label', 'recoverable-body', 'ready'])
      expect(state).toMatchObject({ draft: true, body: botDraftBody })

      state.fail = null
      await run()
      expect(state.calls).toEqual(['label', 'ready', 'final-body'])
      expect(state).toMatchObject({ draft: false, body: finalBody })
    })

    it('finalizes on the next run when the ready transition succeeded but the final body write failed', async () => {
      const { state, run } = createFakePr({ draft: true, body: botDraftBody })
      state.fail = 'finalize'
      await expect(run()).rejects.toThrow(/Failed to update PR #42/)
      expect(state).toMatchObject({ draft: false, body: botDraftBody })

      state.fail = null
      await run()
      expect(state.calls).toEqual(['label', 'final-body'])
      expect(state).toMatchObject({ draft: false, body: finalBody })
    })

    it('does not un-draft the PR when the manual-review label cannot be applied', async () => {
      const { state, run } = createFakePr({ draft: true, body: botDraftBody })
      state.fail = 'label'
      await expect(run()).rejects.toThrow(/Failed to add manual-review label/)
      expect(state.calls).toEqual(['label'])
      expect(state).toMatchObject({ draft: true, body: botDraftBody })
    })

    it('recovers a bot draft that no longer needs manual review', async () => {
      const { state, run } = createFakePr({ draft: true, body: botDraftBody })
      state.fail = 'ready'
      await expect(run([])).rejects.toThrow(/ready failed/)
      expect(state.draft).toBe(true)
      expect(state.body).toContain(MANUAL_REVIEW_PENDING_MARKER)
      expect(state.body).toContain(MANUAL_REVIEW_BOT_DRAFT_MARKER)

      state.fail = null
      await run([])
      expect(state.calls).toEqual(['ready', 'final-body'])
      expect(state).toMatchObject({ draft: false, body: buildBody([]) })
    })

    it('never un-drafts a human draft, even while its metadata is reconciled', async () => {
      for (const body of ['Old body', toPendingManualReviewBody(finalBody)]) {
        const { state, run } = createFakePr({ draft: true, body })
        await run()
        expect(state.calls).toEqual(['label', 'final-body'])
        expect(state).toMatchObject({ draft: true, body: finalBody })
      }
    })

    it('preserves a maintainer draft conversion after ready succeeded but the final body write failed', async () => {
      const { state, run, convertToDraft } = createFakePr({ draft: true, body: botDraftBody })
      state.fail = 'finalize'
      await expect(run()).rejects.toThrow(/Failed to update PR #42/)
      expect(state).toMatchObject({ draft: false, body: botDraftBody })
      expect(state.timelineEvents).toEqual([{ __typename: 'ReadyForReviewEvent' }])

      convertToDraft()
      state.fail = null
      await run()
      expect(state.calls).toEqual(['label', 'final-body'])
      expect(state).toMatchObject({ draft: true, body: finalBody })
    })

    it('fails closed and preserves the draft when timeline lookup fails', async () => {
      const { state, run } = createFakePr({ draft: true, body: botDraftBody })
      state.timelineFail = true
      await expect(run()).rejects.toThrow(/Failed to inspect draft history/)
      expect(state.calls).toEqual([])
      expect(state).toMatchObject({ draft: true, body: botDraftBody })
    })
  })

  it('creates and confirms the manual-review label via GitHub API and fails on empty confirmation', async () => {
    const originalFetch = globalThis.fetch
    const calls: string[] = []
    try {
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = (init?.method ?? 'GET').toUpperCase()
        calls.push(`${method} ${url}`)
        if (method === 'GET' && url.endsWith('/labels/manual-review'))
          return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
        if (method === 'POST' && url.endsWith('/labels')) {
          if (url.includes('/issues/'))
            return new Response(JSON.stringify([{ name: 'manual-review' }]), { status: 200, headers: { 'Content-Type': 'application/json' } })
          return new Response(JSON.stringify({ name: 'manual-review' }), { status: 201, headers: { 'Content-Type': 'application/json' } })
        }
        return new Response('unexpected', { status: 500 })
      }) as typeof fetch

      await ensureManualReviewLabel('Cap-go/capgo.app', 42, 'test-token')
      expect(calls).toEqual([
        'GET https://api.github.com/repos/Cap-go/capgo.app/labels/manual-review',
        'POST https://api.github.com/repos/Cap-go/capgo.app/labels',
        'POST https://api.github.com/repos/Cap-go/capgo.app/issues/42/labels',
      ])

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = (init?.method ?? 'GET').toUpperCase()
        if (method === 'GET' && url.endsWith('/labels/manual-review'))
          return new Response(JSON.stringify({ name: 'manual-review' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        if (method === 'POST' && url.includes('/issues/') && url.endsWith('/labels'))
          return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })
        return new Response('unexpected', { status: 500 })
      }) as typeof fetch

      await expect(ensureManualReviewLabel('Cap-go/capgo.app', 42, 'test-token')).rejects.toThrow(/did not confirm "manual-review"/)
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('automerge-gotrue-pr guards', () => {
  it('accepts strictly a synchronized single-line same-major image bump across all three pinned files', () => {
    expect(validateGoTrueUpgradeDiff(validUpgradeFiles('v2.200.0', 'v2.201.3')))
      .toEqual({ ok: true, fromVersion: 'v2.200.0', toVersion: 'v2.201.3' })
  })

  it('blocks major bumps, downgrades, missing/duplicate/extra files, mismatched versions, extra lines, indentation edits, and wrong images', () => {
    expect(validateGoTrueUpgradeDiff(validUpgradeFiles('v2.200.0', 'v3.0.0')).ok).toBe(false)
    expect(validateGoTrueUpgradeDiff(validUpgradeFiles('v2.200.1', 'v2.200.0')).ok).toBe(false)
    expect(validateGoTrueUpgradeDiff(validUpgradeFiles('v2.200.0', 'v2.200.0')).ok).toBe(false)

    // Missing one of the three files.
    expect(validateGoTrueUpgradeDiff(validUpgradeFiles('v2.200.0', 'v2.200.1').slice(0, 2)).ok).toBe(false)

    // Duplicate entry replacing one expected file.
    const dupFiles = validUpgradeFiles('v2.200.0', 'v2.200.1')
    dupFiles[2] = dupFiles[1]
    expect(validateGoTrueUpgradeDiff(dupFiles).ok).toBe(false)

    // Extra 4th file.
    expect(validateGoTrueUpgradeDiff([
      ...validUpgradeFiles('v2.200.0', 'v2.200.1'),
      { filename: 'README.md', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+hi' },
    ]).ok).toBe(false)

    // Target version mismatch across files.
    const targetMismatch = validUpgradeFiles('v2.200.0', 'v2.200.1')
    targetMismatch[2] = { ...targetMismatch[2], patch: validPatchFor(GOTRUE_LOCAL_DB_COMPOSE_PATH, 'v2.200.0', 'v2.200.2') }
    expect(validateGoTrueUpgradeDiff(targetMismatch).ok).toBe(false)

    // Source version mismatch across files.
    const sourceMismatch = validUpgradeFiles('v2.200.0', 'v2.200.1')
    sourceMismatch[1] = { ...sourceMismatch[1], patch: validPatchFor(GOTRUE_SELFHOST_COMPOSE_PATH, 'v2.199.0', 'v2.200.1') }
    expect(validateGoTrueUpgradeDiff(sourceMismatch).ok).toBe(false)

    // Extra line in one file.
    const extraLine = validUpgradeFiles('v2.200.0', 'v2.200.1')
    extraLine[0] = { ...extraLine[0], additions: 2, patch: `${extraLine[0].patch}\n+  // extra` }
    expect(validateGoTrueUpgradeDiff(extraLine).ok).toBe(false)

    // Wrong image or registry.
    const wrongRegistry = validUpgradeFiles('v2.200.0', 'v2.200.1')
    wrongRegistry[0] = {
      ...wrongRegistry[0],
      patch: "-  image: { reference: 'ghcr.io/other/gotrue:v2.200.0' },\n+  image: { reference: 'ghcr.io/other/gotrue:v2.200.1' },",
    }
    expect(validateGoTrueUpgradeDiff(wrongRegistry).ok).toBe(false)

    // Changed indentation on one file.
    const changedIndent = validUpgradeFiles('v2.200.0', 'v2.200.1')
    changedIndent[1] = {
      ...changedIndent[1],
      patch: '-    image: supabase/gotrue:v2.200.0\n+  image: supabase/gotrue:v2.200.1',
    }
    expect(validateGoTrueUpgradeDiff(changedIndent).ok).toBe(false)
  })

  it('returns ready when all required workflows, jobs, DeepSec, and external checks pass', () => {
    expect(evaluateAutoMergeReadiness(makeReadyInput())).toEqual({ state: 'ready' })
  })

  it('binds required workflow runs strictly to the target PR number, base ref, base SHA, and head SHA', () => {
    const wrongPr = makeReadyInput()
    wrongPr.workflowRuns = wrongPr.workflowRuns.map(run =>
      run.path === '.github/workflows/tests.yml'
        ? { ...run, pullRequests: [{ number: 999, baseRef: 'main', baseSha: wrongPr.baseSha, headSha: wrongPr.headSha }] }
        : run,
    )
    const wrongPrResult = evaluateAutoMergeReadiness(wrongPr)
    expect(wrongPrResult.state).toBe('pending')
    if (wrongPrResult.state === 'pending')
      expect(wrongPrResult.requiredWorkflowsPassed).toBe(false)

    const staleBase = makeReadyInput()
    staleBase.workflowRuns = staleBase.workflowRuns.map(run =>
      run.path === '.github/workflows/selfhost_e2e.yml'
        ? { ...run, pullRequests: [{ number: staleBase.prNumber, baseRef: 'main', baseSha: 'oldbase', headSha: staleBase.headSha }] }
        : run,
    )
    expect(evaluateAutoMergeReadiness(staleBase).state).toBe('pending')

    const wrongBaseRef = makeReadyInput()
    wrongBaseRef.workflowRuns = wrongBaseRef.workflowRuns.map(run =>
      run.path === '.github/workflows/selfhost_images.yml'
        ? { ...run, pullRequests: [{ number: wrongBaseRef.prNumber, baseRef: 'develop', baseSha: wrongBaseRef.baseSha, headSha: wrongBaseRef.headSha }] }
        : run,
    )
    expect(evaluateAutoMergeReadiness(wrongBaseRef).state).toBe('pending')

    const staleHead = makeReadyInput()
    staleHead.workflowRuns = staleHead.workflowRuns.map(run =>
      run.path === '.github/workflows/tests.yml'
        ? { ...run, pullRequests: [{ number: staleHead.prNumber, baseRef: staleHead.baseRef, baseSha: staleHead.baseSha, headSha: 'oldhead' }] }
        : run,
    )
    expect(evaluateAutoMergeReadiness(staleHead).state).toBe('pending')

    const emptyRefs = makeReadyInput()
    emptyRefs.workflowRuns = emptyRefs.workflowRuns.map(run =>
      run.path === '.github/workflows/selfhost_images.yml'
        ? { ...run, pullRequests: [] }
        : run,
    )
    expect(evaluateAutoMergeReadiness(emptyRefs).state).toBe('pending')

    const mismatchedTopLevelHead = makeReadyInput()
    mismatchedTopLevelHead.workflowRuns = mismatchedTopLevelHead.workflowRuns.map(run =>
      run.path === '.github/workflows/tests.yml'
        ? { ...run, headSha: 'olderhead0000000' }
        : run,
    )
    expect(evaluateAutoMergeReadiness(mismatchedTopLevelHead).state).toBe('pending')

    const mismatchedHeadRepo = makeReadyInput()
    mismatchedHeadRepo.workflowRuns = mismatchedHeadRepo.workflowRuns.map(run =>
      run.path === '.github/workflows/tests.yml'
        ? { ...run, headRepositoryFullName: 'other/fork' }
        : run,
    )
    expect(evaluateAutoMergeReadiness(mismatchedHeadRepo).state).toBe('pending')

    const staleAncestor = evaluateAutoMergeReadiness(makeReadyInput({ baseBehindBy: 1, mergeableState: 'clean' }))
    expect(staleAncestor.state).toBe('pending')
    if (staleAncestor.state === 'pending')
      expect(staleAncestor.requiredWorkflowsPassed).toBe(false)

    const explicitBehind = evaluateAutoMergeReadiness(makeReadyInput({ baseBehindBy: 0, mergeableState: 'behind' }))
    expect(explicitBehind.state).toBe('pending')
    if (explicitBehind.state === 'pending')
      expect(explicitBehind.requiredWorkflowsPassed).toBe(false)
  })

  it('handles pending/missing/skipped/failed required workflows and jobs with requiredWorkflowsPassed', () => {
    const base = makeReadyInput()
    const missingWorkflows = evaluateAutoMergeReadiness({ ...base, workflowRuns: [] })
    expect(missingWorkflows.state).toBe('pending')
    if (missingWorkflows.state === 'pending')
      expect(missingWorkflows.requiredWorkflowsPassed).toBe(false)

    const missingJob = makeReadyInput()
    missingJob.workflowRuns = missingJob.workflowRuns.map(run =>
      run.path === '.github/workflows/tests.yml'
        ? { ...run, jobs: (run.jobs ?? []).slice(1) }
        : run,
    )
    const missingJobResult = evaluateAutoMergeReadiness(missingJob)
    expect(missingJobResult.state).toBe('pending')
    if (missingJobResult.state === 'pending')
      expect(missingJobResult.requiredWorkflowsPassed).toBe(false)

    const skippedJob = makeReadyInput()
    skippedJob.workflowRuns = skippedJob.workflowRuns.map(run =>
      run.path === '.github/workflows/selfhost_images.yml'
        ? { ...run, jobs: [{ name: 'capgo-setup applies migrations (amd64)', status: 'completed', conclusion: 'skipped' }] }
        : run,
    )
    expect(evaluateAutoMergeReadiness(skippedJob).state).toBe('blocked')

    const failedWorkflow = makeReadyInput()
    failedWorkflow.workflowRuns = failedWorkflow.workflowRuns.map(run =>
      run.path === '.github/workflows/selfhost_e2e.yml'
        ? { ...run, conclusion: 'failure' }
        : run,
    )
    expect(evaluateAutoMergeReadiness(failedWorkflow).state).toBe('blocked')
  })

  it('gates on DeepSec presence, real runs, and strictly zero-job startup_failure only for deepsec.yml', () => {
    const withoutDeepSec = makeReadyInput()
    withoutDeepSec.workflowRuns = withoutDeepSec.workflowRuns.filter(run => run.path !== DEEPSEC_WORKFLOW_PATH)
    const missingDeepSec = evaluateAutoMergeReadiness(withoutDeepSec)
    expect(missingDeepSec.state).toBe('pending')
    if (missingDeepSec.state === 'pending')
      expect(missingDeepSec.requiredWorkflowsPassed).toBe(true)

    const deepSecRunning = makeReadyInput()
    deepSecRunning.workflowRuns = deepSecRunning.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, status: 'in_progress', conclusion: null } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecRunning).state).toBe('pending')

    // Even if deepSecWorkflowPresent is false, any matching reported run must still be evaluated.
    const deepSecFailureWhenFlagFalse = makeReadyInput({ deepSecWorkflowPresent: false })
    deepSecFailureWhenFlagFalse.workflowRuns = deepSecFailureWhenFlagFalse.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, status: 'completed', conclusion: 'failure' } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecFailureWhenFlagFalse).state).toBe('blocked')

    const deepSecRunningWhenFlagFalse = makeReadyInput({ deepSecWorkflowPresent: false })
    deepSecRunningWhenFlagFalse.workflowRuns = deepSecRunningWhenFlagFalse.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, status: 'in_progress', conclusion: null } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecRunningWhenFlagFalse).state).toBe('pending')

    const deepSecZeroJobStartupFailure = makeReadyInput()
    deepSecZeroJobStartupFailure.workflowRuns = deepSecZeroJobStartupFailure.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, conclusion: 'startup_failure', jobCount: 0 } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecZeroJobStartupFailure)).toEqual({ state: 'ready' })

    const deepSecNonZeroStartupFailure = makeReadyInput()
    deepSecNonZeroStartupFailure.workflowRuns = deepSecNonZeroStartupFailure.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, conclusion: 'startup_failure', jobCount: 1 } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecNonZeroStartupFailure).state).toBe('blocked')

    const deepSecUnknownJobCount = makeReadyInput()
    deepSecUnknownJobCount.workflowRuns = deepSecUnknownJobCount.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH ? { ...run, conclusion: 'startup_failure' } : run,
    )
    expect(evaluateAutoMergeReadiness(deepSecUnknownJobCount).state).toBe('blocked')

    const otherTargetStartupFailure = makeReadyInput()
    otherTargetStartupFailure.workflowRuns = [
      ...otherTargetStartupFailure.workflowRuns,
      { id: 95, path: '.github/workflows/other_target.yml', event: 'pull_request_target', status: 'completed', conclusion: 'startup_failure', jobCount: 0 },
    ]
    expect(evaluateAutoMergeReadiness(otherTargetStartupFailure).state).toBe('blocked')

    const wrongPrDeepSec = makeReadyInput()
    wrongPrDeepSec.workflowRuns = wrongPrDeepSec.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH
        ? { ...run, pullRequests: [{ number: 999, baseRef: 'main', baseSha: wrongPrDeepSec.baseSha, headSha: wrongPrDeepSec.headSha }] }
        : run,
    )
    expect(findMatchingDeepSecRuns(wrongPrDeepSec.workflowRuns, wrongPrDeepSec)).toEqual([])
    expect(evaluateAutoMergeReadiness(wrongPrDeepSec).state).toBe('pending')

    const staleHeadDeepSec = makeReadyInput()
    staleHeadDeepSec.workflowRuns = staleHeadDeepSec.workflowRuns.map(run =>
      run.path === DEEPSEC_WORKFLOW_PATH
        ? { ...run, headSha: 'previoushead000', conclusion: 'startup_failure', jobCount: 0 }
        : run,
    )
    expect(findMatchingDeepSecRuns(staleHeadDeepSec.workflowRuns, staleHeadDeepSec)).toEqual([])
    expect(evaluateAutoMergeReadiness(staleHeadDeepSec).state).toBe('pending')

    expect(parseWorkflowRunJobCount({ total_count: 0, jobs: [] })).toBe(0)
    expect(parseWorkflowRunJobCount({ jobs: [] })).toBe(0)
    expect(parseWorkflowRunJobCount({ total_count: 1 })).toBe(1)
    expect(parseWorkflowRunJobCount({})).toBeUndefined()
    expect(parseWorkflowRunJobCount(null)).toBeUndefined()

    const automergeSource = readFileSync(resolve(import.meta.dirname, '../scripts/automerge-gotrue-pr.ts'), 'utf8')
    expect(automergeSource).not.toContain('MAX_DEEPSEC_PAGES')
    expect(automergeSource).not.toContain('created=${createdFilter}')
    expect(automergeSource).toContain('head_sha=${encodeURIComponent(targetRef.headSha)}')
    expect(automergeSource).toContain('parseWorkflowRunJobCount')
    expect(automergeSource).toContain('fetchBranchBehindBy(repo, pr.base.ref, pr.head.sha, token)')
    expect(automergeSource).toContain('fresh.base.sha !== pr.base.sha')
    expect(automergeSource).toContain('evaluateAutoMergeReadiness(await buildAutoMergeInput(args.repo, fresh, token))')
  })

  it('requires success by default for external checks and non-required workflows except explicit narrow allowlists', () => {
    expect(evaluateAutoMergeReadiness(makeReadyInput({
      checkRuns: [
        { id: 1, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'neutral' },
      ],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      checkRuns: [
        { id: 1, name: 'cubic · AI code reviewer', appSlug: 'cubic-dev-ai', status: 'completed', conclusion: 'skipped' },
      ],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      checkRuns: [
        { id: 1, name: 'Supabase Preview', appSlug: 'other-app', status: 'completed', conclusion: 'skipped' },
        { id: 2, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success' },
      ],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      checkRuns: [
        { id: 1, name: 'CodeQL', appSlug: 'github-advanced-security', status: 'completed', conclusion: 'neutral' },
        { id: 2, name: 'Supabase Preview', appSlug: 'supabase', status: 'completed', conclusion: 'skipped' },
        { id: 3, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success' },
      ],
    }))).toEqual({ state: 'ready' })

    const retrySkipped = makeReadyInput()
    retrySkipped.workflowRuns = [
      ...retrySkipped.workflowRuns,
      { id: 50, path: '.github/workflows/retry_transient_ci.yml', event: 'workflow_run', status: 'completed', conclusion: 'skipped' },
    ]
    expect(evaluateAutoMergeReadiness(retrySkipped)).toEqual({ state: 'ready' })

    const otherSkipped = makeReadyInput()
    otherSkipped.workflowRuns = [
      ...otherSkipped.workflowRuns,
      { id: 51, path: '.github/workflows/repo_weight.yml', event: 'pull_request', status: 'completed', conclusion: 'skipped' },
    ]
    expect(evaluateAutoMergeReadiness(otherSkipped).state).toBe('blocked')
  })

  it('tracks superseded reruns, ignored self workflows, and paginated commit-status aggregates', () => {
    const superseded = makeReadyInput({
      checkRuns: [
        { id: 1, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'cancelled' },
        { id: 2, name: 'CodeRabbit', appSlug: 'coderabbitai', status: 'completed', conclusion: 'success' },
      ],
    })
    expect(evaluateAutoMergeReadiness(superseded)).toEqual({ state: 'ready' })

    const ignoredSelfAndPushTests = makeReadyInput()
    ignoredSelfAndPushTests.workflowRuns = [
      ...ignoredSelfAndPushTests.workflowRuns,
      { id: 51, path: '.github/workflows/upgrade_gotrue.yml', event: 'schedule', status: 'in_progress', conclusion: null },
      { id: 52, path: '.github/workflows/tests.yml', event: 'push', status: 'completed', conclusion: 'skipped' },
    ]
    expect(evaluateAutoMergeReadiness(ignoredSelfAndPushTests)).toEqual({ state: 'ready' })

    const succeededPushTests = makeReadyInput()
    succeededPushTests.workflowRuns = [
      ...succeededPushTests.workflowRuns,
      { id: 53, path: '.github/workflows/tests.yml', event: 'push', status: 'completed', conclusion: 'success' },
    ]
    expect(evaluateAutoMergeReadiness(succeededPushTests)).toEqual({ state: 'ready' })

    const failedPushTests = makeReadyInput()
    failedPushTests.workflowRuns = [
      ...failedPushTests.workflowRuns,
      { id: 54, path: '.github/workflows/tests.yml', event: 'push', status: 'completed', conclusion: 'failure' },
    ]
    expect(evaluateAutoMergeReadiness(failedPushTests).state).toBe('blocked')

    const cancelledPushTests = makeReadyInput()
    cancelledPushTests.workflowRuns = [
      ...cancelledPushTests.workflowRuns,
      { id: 55, path: '.github/workflows/tests.yml', event: 'push', status: 'completed', conclusion: 'cancelled' },
    ]
    expect(evaluateAutoMergeReadiness(cancelledPushTests).state).toBe('blocked')

    const runningPushTests = makeReadyInput()
    runningPushTests.workflowRuns = [
      ...runningPushTests.workflowRuns,
      { id: 56, path: '.github/workflows/tests.yml', event: 'push', status: 'in_progress', conclusion: null },
    ]
    const runningPushDecision = evaluateAutoMergeReadiness(runningPushTests)
    expect(runningPushDecision.state).toBe('pending')
    if (runningPushDecision.state === 'pending')
      expect(runningPushDecision.requiredWorkflowsPassed).toBe(true)

    const pendingExternal = evaluateAutoMergeReadiness(makeReadyInput({
      checkRuns: [{ id: 10, name: 'SonarCloud', appSlug: 'sonarcloud', status: 'in_progress', conclusion: null }],
    }))
    expect(pendingExternal.state).toBe('pending')
    if (pendingExternal.state === 'pending')
      expect(pendingExternal.requiredWorkflowsPassed).toBe(true)

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      commitStatusSummary: { state: 'failure', totalCount: 105 },
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      commitStatusSummary: { state: 'pending', totalCount: 105 },
    })).state).toBe('pending')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      commitStatuses: [{ context: 'ci/ext', state: 'pending' }],
    })).state).toBe('pending')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      commitStatuses: [{ context: 'ci/ext', state: 'failure' }],
    })).state).toBe('blocked')
  })

  it('enforces requested reviewers, review state, opt-out labels, and draft/fork/mergeability guards', () => {
    expect(evaluateAutoMergeReadiness(makeReadyInput({
      requestedReviewers: ['maintainer'],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      requestedTeams: ['security'],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      reviews: [{ login: 'reviewer', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-22T10:00:00Z' }],
    })).state).toBe('blocked')

    expect(evaluateAutoMergeReadiness(makeReadyInput({
      reviews: [
        { login: 'reviewer', state: 'CHANGES_REQUESTED', submittedAt: '2026-12-22T10:00:00Z' },
        { login: 'reviewer', state: 'APPROVED', submittedAt: '2026-12-22T11:00:00Z' },
      ],
    }))).toEqual({ state: 'ready' })

    for (const label of OPT_OUT_LABELS) {
      expect(evaluateAutoMergeReadiness(makeReadyInput({ labels: [label] })).state).toBe('blocked')
    }
    expect(evaluateAutoMergeReadiness(makeReadyInput({ labels: ['DO NOT MERGE'] })).state).toBe('blocked')
    expect(isOptOutLabel('DO NOT MERGE')).toBe(true)
    expect(isOptOutLabel('do-not-merge')).toBe(true)
    expect(isOptOutLabel('HOLD')).toBe(true)
    expect(isOptOutLabel('manual-review')).toBe(true)
    expect(isOptOutLabel('manual review')).toBe(true)
    expect(isOptOutLabel('dependencies')).toBe(false)

    // Pending manual-review setup marker blocks auto-merge even with no label and non-draft state.
    expect(evaluateAutoMergeReadiness(makeReadyInput({
      labels: [],
      draft: false,
      prBody: `Body\n\n${MANUAL_REVIEW_PENDING_MARKER}`,
    })).state).toBe('blocked')

    // Deliberate label removal after finalized marker stays eligible for auto-merge for the exact pair.
    expect(evaluateAutoMergeReadiness(makeReadyInput({
      labels: [],
      draft: false,
      prBody: `Body\n\n${manualReviewBodyMarker({ currentVersion: 'v2.200.0', targetVersion: 'v2.200.1', migrationFiles: ['migrations/a.sql'] })}`,
    }))).toEqual({ state: 'ready' })

    // Version-bound clearance must NOT carry over to a different image version diff.
    const bumpedFiles = validUpgradeFiles('v2.200.0', 'v2.200.2')
    const mismatchedManualDecision = evaluateAutoMergeReadiness(makeReadyInput({
      labels: [],
      draft: false,
      files: bumpedFiles,
      prBody: `Body\n\n${manualReviewBodyMarker({ currentVersion: 'v2.200.0', targetVersion: 'v2.200.1', migrationFiles: ['migrations/a.sql'] })}`,
    }))
    expect(mismatchedManualDecision.state).toBe('pending')
    if (mismatchedManualDecision.state === 'pending')
      expect(mismatchedManualDecision.requiredWorkflowsPassed).toBe(false)

    const mismatchedAutoDecision = evaluateAutoMergeReadiness(makeReadyInput({
      labels: [],
      draft: false,
      files: bumpedFiles,
      prBody: `Body\n\n${autoUpgradeBodyMarker('v2.200.0', 'v2.200.1')}`,
    }))
    expect(mismatchedAutoDecision.state).toBe('pending')
    if (mismatchedAutoDecision.state === 'pending')
      expect(mismatchedAutoDecision.requiredWorkflowsPassed).toBe(false)

    const missingMarkerDecision = evaluateAutoMergeReadiness(makeReadyInput({
      labels: [],
      draft: false,
      prBody: '',
    }))
    expect(missingMarkerDecision.state).toBe('pending')
    if (missingMarkerDecision.state === 'pending')
      expect(missingMarkerDecision.requiredWorkflowsPassed).toBe(false)

    // GitHub reports mergeableState === 'blocked' under ruleset 18424248 (1 approval required, bypassed by PAT).
    expect(evaluateAutoMergeReadiness(makeReadyInput({
      mergeable: true,
      mergeableState: 'blocked',
      reviews: [],
    }))).toEqual({ state: 'ready' })

    expect(evaluateAutoMergeReadiness(makeReadyInput({ draft: true })).state).toBe('blocked')
    expect(evaluateAutoMergeReadiness(makeReadyInput({ headRepoFullName: 'other/fork' })).state).toBe('blocked')
    expect(evaluateAutoMergeReadiness(makeReadyInput({ mergeable: false, mergeableState: 'dirty' })).state).toBe('blocked')
    const unknownMergeable = evaluateAutoMergeReadiness(makeReadyInput({ mergeable: null, mergeableState: 'unknown' }))
    expect(unknownMergeable.state).toBe('pending')
    if (unknownMergeable.state === 'pending')
      expect(unknownMergeable.requiredWorkflowsPassed).toBe(true)
  })

  it('builds auto-merge inputs fail-closed across stale base, DeepSec head mismatch, and unknown job count', async () => {
    const originalFetch = globalThis.fetch
    const pr: GitHubPr = {
      number: 42,
      title: 'chore(auth): upgrade GoTrue to v2.200.1',
      body: autoUpgradeBodyMarker('v2.200.0', 'v2.200.1'),
      state: 'open',
      draft: false,
      created_at: '2026-12-23T00:00:00Z',
      mergeable: true,
      mergeable_state: 'clean',
      labels: [],
      base: { ref: 'main', sha: 'base1234567890', repo: { full_name: 'Cap-go/capgo.app' } },
      head: { ref: GOTRUE_UPGRADE_BRANCH, sha: 'head4567890123', repo: { full_name: 'Cap-go/capgo.app' } },
    }
    const matchingPullRequests = [
      { number: 42, base: { ref: 'main', sha: 'base1234567890' }, head: { sha: 'head4567890123' } },
    ]
    const makeMockFetch = (options: {
      behindBy: number
      deepSecHeadSha: string
      deepSecJobsPayload: unknown
      deepSecRunsStatus?: number
      deepSecBaseContentStatus?: number
      headRunsDeepSecConclusion?: string | null
    }) => {
      return (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
        if (url.includes('/pulls/42/files'))
          return json(validUpgradeFiles('v2.200.0', 'v2.200.1'))
        if (url.includes('/pulls/42/reviews'))
          return json([])
        if (url.includes('/pulls/42/requested_reviewers'))
          return json({ users: [], teams: [] })
        if (url.includes('/compare/main...head4567890123'))
          return json({ behind_by: options.behindBy })
        // The recorded base SHA is an ancestor of the head even after main advances, as on GitHub.
        if (url.includes('/compare/base1234567890...head4567890123'))
          return json({ behind_by: 0 })
        if (url.includes(`/contents/${DEEPSEC_WORKFLOW_PATH}?ref=base1234567890`))
          return json({}, options.deepSecBaseContentStatus ?? 404)
        if (url.includes('/actions/workflows/deepsec.yml/runs')) {
          if (options.deepSecRunsStatus && options.deepSecRunsStatus !== 200)
            return json({ message: 'Not Found' }, options.deepSecRunsStatus)
          return json({
            workflow_runs: [
              {
                id: 80,
                path: DEEPSEC_WORKFLOW_PATH,
                event: 'pull_request_target',
                status: 'completed',
                conclusion: 'startup_failure',
                head_sha: options.deepSecHeadSha,
                head_repository: { full_name: 'Cap-go/capgo.app' },
                pull_requests: matchingPullRequests,
              },
            ],
          })
        }
        if (url.includes('/actions/runs/80/jobs'))
          return json(options.deepSecJobsPayload)
        if (url.includes('/actions/runs?head_sha=')) {
          const runs = Object.keys(EXPECTED_REQUIRED_WORKFLOW_JOBS).map((path, index) => ({
            id: index + 1,
            path,
            event: 'pull_request',
            status: 'completed',
            conclusion: 'success',
            head_sha: 'head4567890123',
            head_repository: { full_name: 'Cap-go/capgo.app' },
            pull_requests: matchingPullRequests,
          }))
          if (options.headRunsDeepSecConclusion !== undefined) {
            runs.push({
              id: 81,
              path: DEEPSEC_WORKFLOW_PATH,
              event: 'pull_request_target',
              status: options.headRunsDeepSecConclusion === null ? 'in_progress' : 'completed',
              conclusion: options.headRunsDeepSecConclusion ?? '',
              head_sha: options.deepSecHeadSha,
              head_repository: { full_name: 'Cap-go/capgo.app' },
              pull_requests: matchingPullRequests,
            })
          }
          return json({ workflow_runs: runs })
        }
        const runJobsMatch = /\/actions\/runs\/(\d+)\/jobs/.exec(url)
        if (runJobsMatch) {
          const path = Object.keys(EXPECTED_REQUIRED_WORKFLOW_JOBS)[Number(runJobsMatch[1]) - 1]
          const names = EXPECTED_REQUIRED_WORKFLOW_JOBS[path as keyof typeof EXPECTED_REQUIRED_WORKFLOW_JOBS]
          return json({ jobs: names.map(name => ({ name, status: 'completed', conclusion: 'success' })) })
        }
        if (url.includes('/check-runs'))
          return json({ check_runs: [] })
        if (url.includes('/status?per_page='))
          return json({ state: 'pending', total_count: 0, statuses: [] })
        return new Response(`unexpected url: ${url}`, { status: 500 })
      }) as typeof fetch
    }

    try {
      globalThis.fetch = makeMockFetch({ behindBy: 0, deepSecHeadSha: 'head4567890123', deepSecJobsPayload: { total_count: 0, jobs: [] } })
      expect(await fetchBranchBehindBy('Cap-go/capgo.app', 'main', 'head4567890123', 'tok')).toBe(0)
      expect(evaluateAutoMergeReadiness(await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok'))).toEqual({ state: 'ready' })

      // Main advanced: GitHub still reports the PR as clean and every run still matches the recorded base SHA.
      globalThis.fetch = makeMockFetch({ behindBy: 7, deepSecHeadSha: 'head4567890123', deepSecJobsPayload: { total_count: 0, jobs: [] } })
      expect(evaluateAutoMergeReadiness(await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok'))).toEqual({
        state: 'pending',
        requiredWorkflowsPassed: false,
        reasons: ['PR head head456 does not contain the latest main (behind_by=7, mergeable_state=clean); waiting for refresh and fresh CI'],
      })

      globalThis.fetch = makeMockFetch({ behindBy: 0, deepSecHeadSha: 'previoushead000', deepSecJobsPayload: { total_count: 0, jobs: [] } })
      expect(evaluateAutoMergeReadiness(await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')).state).toBe('pending')

      globalThis.fetch = makeMockFetch({ behindBy: 0, deepSecHeadSha: 'head4567890123', deepSecJobsPayload: {} })
      expect(evaluateAutoMergeReadiness(await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')).state).toBe('blocked')

      // Conflicting API responses: workflow-specific 404 cannot suppress a matching DeepSec failure from head runs.
      globalThis.fetch = makeMockFetch({
        behindBy: 0,
        deepSecHeadSha: 'head4567890123',
        deepSecJobsPayload: {},
        deepSecRunsStatus: 404,
        deepSecBaseContentStatus: 404,
        headRunsDeepSecConclusion: 'failure',
      })
      expect(evaluateAutoMergeReadiness(await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')).state).toBe('blocked')

      // Workflow-specific 404 with file still present on base SHA stays pending.
      globalThis.fetch = makeMockFetch({
        behindBy: 0,
        deepSecHeadSha: 'head4567890123',
        deepSecJobsPayload: {},
        deepSecRunsStatus: 404,
        deepSecBaseContentStatus: 200,
      })
      const basePresentInput = await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')
      expect(basePresentInput.deepSecWorkflowPresent).toBe(true)
      expect(evaluateAutoMergeReadiness(basePresentInput).state).toBe('pending')

      // Workflow-specific 404 with file confirmed absent on base SHA and no matching run is ready.
      globalThis.fetch = makeMockFetch({
        behindBy: 0,
        deepSecHeadSha: 'head4567890123',
        deepSecJobsPayload: {},
        deepSecRunsStatus: 404,
        deepSecBaseContentStatus: 404,
      })
      const baseAbsentInput = await buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')
      expect(baseAbsentInput.deepSecWorkflowPresent).toBe(false)
      expect(evaluateAutoMergeReadiness(baseAbsentInput)).toEqual({ state: 'ready' })

      // Workflow-specific 404 with failing base contents lookup fails closed.
      globalThis.fetch = makeMockFetch({
        behindBy: 0,
        deepSecHeadSha: 'head4567890123',
        deepSecJobsPayload: {},
        deepSecRunsStatus: 404,
        deepSecBaseContentStatus: 403,
      })
      await expect(buildAutoMergeInput('Cap-go/capgo.app', pr, 'tok')).rejects.toThrow(/HTTP 403/)
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('workflow and config invariants', () => {
  const root = resolve(import.meta.dirname, '..')

  it('keeps REQUIRED_WORKFLOW_JOBS equal to the independent expected set and matching workflow YAML job names', () => {
    expect(REQUIRED_WORKFLOW_JOBS).toEqual(EXPECTED_REQUIRED_WORKFLOW_JOBS)

    for (const [workflowPath, requiredNames] of Object.entries(EXPECTED_REQUIRED_WORKFLOW_JOBS)) {
      const workflow = parse(readFileSync(resolve(root, workflowPath), 'utf8')) as {
        jobs: Record<string, {
          name?: string
          strategy?: { matrix?: { shard?: string[], include?: Array<{ shard?: string }> } }
        }>
      }
      const expandedNames = new Set<string>()
      for (const job of Object.values(workflow.jobs)) {
        if (!job.name)
          continue
        const shards = job.strategy?.matrix?.shard
          ?? job.strategy?.matrix?.include?.map(entry => entry.shard).filter((s): s is string => Boolean(s))
        if (shards && shards.length > 0 && job.name.includes('${{ matrix.shard }}')) {
          for (const shard of shards)
            expandedNames.add(job.name.replace('${{ matrix.shard }}', shard))
        }
        else {
          expandedNames.add(job.name)
        }
      }
      for (const name of requiredNames) {
        expect(expandedNames.has(name), `${workflowPath} missing job "${name}"`).toBe(true)
      }
    }
  })

  it('triggers Playwright E2E for GoTrue changes, consolidates upgrade/automerge safely, and disables Renovate for GoTrue', () => {
    const testsYaml = readFileSync(resolve(root, '.github/workflows/tests.yml'), 'utf8')
    expect(testsYaml).toContain("- 'backend/functions/**'")
    expect(testsYaml).toContain("- 'cloudflare_workers/gotrue/**'")
    expect(testsYaml).not.toContain('Build GoTrue image')
    expect(testsYaml).not.toContain('capgo-auth:local')

    for (const workflowFile of ['.github/workflows/visual-diff.yml', '.github/workflows/marketing_screenshots.yml']) {
      const content = readFileSync(resolve(root, workflowFile), 'utf8')
      expect(content, workflowFile).not.toContain('Build GoTrue image')
      expect(content, workflowFile).not.toContain('capgo-auth:local')
    }

    const selfhostE2eYaml = readFileSync(resolve(root, '.github/workflows/selfhost_e2e.yml'), 'utf8')
    expect(selfhostE2eYaml).toContain('cloudflare_workers/gotrue/cloudflare.config.ts')
    expect(selfhostE2eYaml).not.toContain('cloudflare_workers/gotrue/Dockerfile')

    expect(existsSync(resolve(root, '.github/workflows/automerge_gotrue.yml'))).toBe(false)
    expect(existsSync(resolve(root, 'cloudflare_workers/gotrue/Dockerfile'))).toBe(false)
    expect(existsSync(resolve(root, 'cloudflare_workers/gotrue/supabase-ca.crt'))).toBe(false)

    const pinnedContents: Record<string, string> = {}
    for (const target of GOTRUE_IMAGE_TARGETS) {
      pinnedContents[target.path] = readFileSync(resolve(root, target.path), 'utf8')
      expect(pinnedContents[target.path], target.path).not.toContain('capgo-auth:local')
    }
    expect(readPinnedGoTrueVersion(pinnedContents)).toMatch(/^v\d+\.\d+\.\d+$/)
    for (const composePath of [GOTRUE_SELFHOST_COMPOSE_PATH, GOTRUE_LOCAL_DB_COMPOSE_PATH]) {
      const compose = parse(pinnedContents[composePath]) as { services: { auth: { image?: string, build?: unknown } } }
      expect(compose.services.auth.build, composePath).toBeUndefined()
      expect(compose.services.auth.image, composePath).toMatch(/^supabase\/gotrue:v\d+\.\d+\.\d+$/)
    }

    const upgradeWorkflow = parse(readFileSync(resolve(root, '.github/workflows/upgrade_gotrue.yml'), 'utf8')) as {
      permissions?: Record<string, string>
      concurrency?: { group?: string, 'cancel-in-progress'?: boolean }
      jobs: Record<string, { if?: string, steps?: Array<{ name?: string, if?: string }> }>
    }
    expect(upgradeWorkflow.permissions).toEqual({})
    expect(upgradeWorkflow.concurrency).toEqual({ group: 'gotrue-upgrade', 'cancel-in-progress': false })
    expect(upgradeWorkflow.jobs.upgrade.if).toContain("github.ref == 'refs/heads/main'")
    expect(upgradeWorkflow.jobs.automerge.if).toContain("github.event_name == 'workflow_run'")
    const hourlyMergeStep = upgradeWorkflow.jobs.upgrade.steps?.find(step => step.name === 'Auto-merge existing GoTrue PR if all checks passed')
    expect(hourlyMergeStep?.if).toBe("steps.upgrade.outputs.action != 'pr_opened' && steps.upgrade.outputs.action != 'pr_updated' && !inputs.dry_run")

    const renovate = JSON.parse(readFileSync(resolve(root, 'renovate.json'), 'utf8')) as {
      packageRules: Array<{ matchPackageNames?: string[], enabled?: boolean }>
    }
    const gotrueRule = renovate.packageRules.find(rule => rule.matchPackageNames?.includes('supabase/gotrue'))
    expect(gotrueRule?.enabled).toBe(false)
  })

  it('resolves two-phase.sh default GOTRUE_IMAGE directly from cloudflare_workers/gotrue/cloudflare.config.ts', () => {
    const configPath = resolve(root, GOTRUE_CLOUDFLARE_CONFIG_PATH)
    const configContent = readFileSync(configPath, 'utf8')
    const expected = `supabase/gotrue:${readGoTrueVersionFromFile(configContent, GOTRUE_IMAGE_TARGETS[0])}`
    const scriptPath = resolve(root, 'selfhost/capgo-setup/test/two-phase.sh')
    const script = readFileSync(scriptPath, 'utf8')

    const configRelMatch = /GOTRUE_CONFIG="\$\(dirname "\$\{BASH_SOURCE\[0\]\}"\)\/([^"]+)"/.exec(script)
    expect(configRelMatch).not.toBeNull()
    expect(resolve(dirname(scriptPath), configRelMatch![1])).toBe(configPath)

    const awkMatch = /awk -F"'" '([\s\S]+?)' "\$GOTRUE_CONFIG"/.exec(script)
    expect(awkMatch).not.toBeNull()
    const awkProgram = awkMatch![1].replaceAll("'\\''", "'")
    const resolved = execFileSync('awk', ['-F', "'", awkProgram, configPath], { encoding: 'utf8' }).trim()
    expect(resolved).toBe(expected)
  })
})
