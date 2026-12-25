import process from 'node:process'
import {
  compareSemver,
  fetchBranchBehindBy,
  GOTRUE_IMAGE_TARGETS,
  GOTRUE_UPGRADE_BRANCH,
  hasVerifiedUpgradeBodyMarker,
  MANUAL_REVIEW_PENDING_MARKER,
  nextLink,
  parseSemverTag,
} from './upgrade-gotrue.ts'

const GITHUB_API_BASE = 'https://api.github.com'
const FETCH_MAX_ATTEMPTS = 3
const IGNORED_WORKFLOW_PATHS = new Set([
  '.github/workflows/upgrade_gotrue.yml',
])
const ALLOWED_SKIPPED_WORKFLOWS = new Set([
  '.github/workflows/retry_transient_ci.yml',
])
const ALLOWED_NEUTRAL_EXTERNAL_CHECKS = new Set([
  'github-advanced-security:CodeQL',
])
const ALLOWED_SKIPPED_EXTERNAL_CHECKS = new Set([
  'supabase:Supabase Preview',
])

export const DEEPSEC_WORKFLOW_PATH = '.github/workflows/deepsec.yml'
export const OPT_OUT_LABELS = new Set(['do-not-merge', 'hold', 'manual-review'])

export function isOptOutLabel(label: string): boolean {
  const normalized = label.trim().toLowerCase().replace(/[\s_]+/g, '-')
  return OPT_OUT_LABELS.has(normalized)
}

export function parseWorkflowRunJobCount(payload: unknown): number | undefined {
  if (!payload || typeof payload !== 'object')
    return undefined
  const record = payload as { total_count?: unknown, jobs?: unknown }
  if (typeof record.total_count === 'number' && Number.isInteger(record.total_count) && record.total_count >= 0)
    return record.total_count
  if (Array.isArray(record.jobs))
    return record.jobs.length
  return undefined
}

export const REQUIRED_WORKFLOW_JOBS = {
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

export interface PullRequestFile {
  filename: string
  status: string
  additions: number
  deletions: number
  patch?: string
}

export type DiffValidationResult =
  | { ok: true, fromVersion: string, toVersion: string }
  | { ok: false, reason: string }

export interface WorkflowPullRequestRef {
  number: number
  baseRef: string
  baseSha: string
  headSha: string
}

export interface WorkflowRunInfo {
  id: number
  path: string
  event: string
  status: string
  conclusion: string | null
  headSha?: string
  headRepositoryFullName?: string | null
  jobs?: readonly WorkflowJobInfo[]
  jobCount?: number
  pullRequests?: readonly WorkflowPullRequestRef[]
}

export interface WorkflowJobInfo {
  name: string
  status: string
  conclusion: string | null
}

export interface ExternalCheckRunInfo {
  id: number
  name: string
  appSlug: string | null
  status: string
  conclusion: string | null
}

export interface CommitStatusInfo {
  context: string
  state: 'pending' | 'success' | 'failure' | 'error'
}

export interface CommitStatusSummary {
  state: 'pending' | 'success' | 'failure' | 'error'
  totalCount: number
}

export interface ReviewInfo {
  login: string
  state: string
  submittedAt: string | null
}

export interface AutoMergeInput {
  prNumber: number
  baseSha: string
  headSha: string
  prBody?: string | null
  baseBehindBy: number
  state: string
  draft: boolean
  baseRef: string
  headRef: string
  baseRepoFullName: string
  headRepoFullName: string | null
  labels: readonly string[]
  mergeable: boolean | null
  mergeableState: string
  files: readonly PullRequestFile[]
  reviews: readonly ReviewInfo[]
  requestedReviewers: readonly string[]
  requestedTeams: readonly string[]
  workflowRuns: readonly WorkflowRunInfo[]
  deepSecWorkflowPresent: boolean
  checkRuns: readonly ExternalCheckRunInfo[]
  commitStatuses: readonly CommitStatusInfo[]
  commitStatusSummary?: CommitStatusSummary
}

export type AutoMergeDecision =
  | { state: 'ready' }
  | { state: 'pending', reasons: string[], requiredWorkflowsPassed: boolean }
  | { state: 'blocked', reasons: string[] }

export function validateGoTrueUpgradeDiff(files: readonly PullRequestFile[]): DiffValidationResult {
  const expectedByPath = new Map(GOTRUE_IMAGE_TARGETS.map(target => [target.path, target]))
  if (files.length !== expectedByPath.size)
    return { ok: false, reason: `Expected exactly ${expectedByPath.size} changed files, found ${files.length}` }

  const seenPaths = new Set<string>()
  let fromVersion: string | null = null
  let toVersion: string | null = null

  for (const file of files) {
    const target = expectedByPath.get(file.filename)
    if (!target)
      return { ok: false, reason: `Unexpected changed file: ${file.filename}` }
    if (seenPaths.has(file.filename))
      return { ok: false, reason: `Duplicate changed file entry: ${file.filename}` }
    seenPaths.add(file.filename)

    if (file.status !== 'modified')
      return { ok: false, reason: `Expected ${file.filename} to be modified, got ${file.status}` }
    if (file.additions !== 1 || file.deletions !== 1)
      return { ok: false, reason: `Expected a 1-line replacement (+1/-1) in ${file.filename}, got +${file.additions}/-${file.deletions}` }
    if (!file.patch)
      return { ok: false, reason: `Missing patch for ${file.filename}` }

    const lines = file.patch.split(/\r?\n/)
    const removed = lines.filter(line => line.startsWith('-') && !line.startsWith('---'))
    const added = lines.filter(line => line.startsWith('+') && !line.startsWith('+++'))
    if (removed.length !== 1 || added.length !== 1)
      return { ok: false, reason: `Expected exactly 1 removed and 1 added diff line in ${file.filename}, got -${removed.length}/+${added.length}` }

    const removedMatch = target.removedLinePattern.exec(removed[0])
    const addedMatch = target.addedLinePattern.exec(added[0])
    if (!removedMatch || !addedMatch || removedMatch[1] !== addedMatch[1])
      return { ok: false, reason: `Diff in ${file.filename} does not strictly update "${target.description}"` }

    const fileFrom = parseSemverTag(removedMatch[2])
    const fileTo = parseSemverTag(addedMatch[2])
    if (!fileFrom || !fileTo)
      return { ok: false, reason: `Invalid semver tag in ${file.filename} diff` }
    if (fromVersion === null)
      fromVersion = fileFrom.tag
    else if (fileFrom.tag !== fromVersion)
      return { ok: false, reason: `Mismatched source GoTrue versions across files: ${fromVersion} vs ${fileFrom.tag} (${file.filename})` }
    if (toVersion === null)
      toVersion = fileTo.tag
    else if (fileTo.tag !== toVersion)
      return { ok: false, reason: `Mismatched target GoTrue versions across files: ${toVersion} vs ${fileTo.tag} (${file.filename})` }
  }

  for (const path of expectedByPath.keys()) {
    if (!seenPaths.has(path))
      return { ok: false, reason: `Missing expected changed file: ${path}` }
  }

  const fromSemver = parseSemverTag(fromVersion!)
  const toSemver = parseSemverTag(toVersion!)
  if (!fromSemver || !toSemver)
    return { ok: false, reason: 'Invalid semver tag in GoTrue upgrade diff' }
  if (compareSemver(toSemver, fromSemver) <= 0)
    return { ok: false, reason: `Target version ${toSemver.tag} is not newer than ${fromSemver.tag}` }
  if (toSemver.major !== fromSemver.major)
    return { ok: false, reason: `Major version upgrade (${fromSemver.tag} -> ${toSemver.tag}) requires manual review` }

  return { ok: true, fromVersion: fromSemver.tag, toVersion: toSemver.tag }
}

function findBlockingReviews(reviews: readonly ReviewInfo[]): string[] {
  const decisive = new Map<string, { state: string, order: number, time: number }>()
  reviews.forEach((review, index) => {
    if (review.state !== 'APPROVED' && review.state !== 'CHANGES_REQUESTED' && review.state !== 'DISMISSED')
      return
    const time = review.submittedAt ? Date.parse(review.submittedAt) : Number.NaN
    const existing = decisive.get(review.login)
    if (!existing) {
      decisive.set(review.login, { state: review.state, order: index, time })
      return
    }
    const isNewer = Number.isFinite(time) && Number.isFinite(existing.time)
      ? time > existing.time || (time === existing.time && index > existing.order)
      : index > existing.order
    if (isNewer)
      decisive.set(review.login, { state: review.state, order: index, time })
  })

  return [...decisive.entries()]
    .filter(([, entry]) => entry.state === 'CHANGES_REQUESTED')
    .map(([login]) => `Reviewer ${login} requested changes`)
}

function latestByKey<T extends { id: number }>(items: readonly T[], keyFn: (item: T) => string): Map<string, T> {
  const latest = new Map<string, T>()
  for (const item of items) {
    const key = keyFn(item)
    const existing = latest.get(key)
    if (!existing || item.id > existing.id)
      latest.set(key, item)
  }
  return latest
}

function matchesTargetPrIntegration(
  run: Pick<WorkflowRunInfo, 'headSha' | 'headRepositoryFullName' | 'pullRequests'>,
  target: { prNumber: number, baseRef: string, baseSha: string, headSha: string, baseRepoFullName: string },
): boolean {
  if (run.headSha !== target.headSha)
    return false
  if (run.headRepositoryFullName !== target.baseRepoFullName)
    return false
  return Boolean(run.pullRequests?.some(pr =>
    pr.number === target.prNumber
    && pr.baseRef === target.baseRef
    && pr.baseSha === target.baseSha
    && pr.headSha === target.headSha,
  ))
}

export function findMatchingDeepSecRuns(
  runs: readonly WorkflowRunInfo[],
  target: { prNumber: number, baseRef: string, baseSha: string, headSha: string, baseRepoFullName: string },
): WorkflowRunInfo[] {
  return runs.filter(run =>
    run.path === DEEPSEC_WORKFLOW_PATH
    && run.event === 'pull_request_target'
    && matchesTargetPrIntegration(run, target),
  )
}

function isAcceptableWorkflowConclusion(run: WorkflowRunInfo): boolean {
  if (run.conclusion === 'success')
    return true
  if (run.conclusion === 'skipped' && ALLOWED_SKIPPED_WORKFLOWS.has(run.path))
    return true
  // deepsec.yml (pull_request_target) currently fails with 0-job startup_failure repo-wide;
  // any real run (jobCount > 0 or unknown) or any other workflow stays blocked.
  if (
    run.path === DEEPSEC_WORKFLOW_PATH
    && run.event === 'pull_request_target'
    && run.conclusion === 'startup_failure'
    && run.jobCount === 0
  ) {
    return true
  }
  return false
}

function isAcceptableExternalCheckConclusion(check: ExternalCheckRunInfo): boolean {
  if (check.conclusion === 'success')
    return true
  const key = `${check.appSlug ?? 'unknown'}:${check.name}`
  if (check.conclusion === 'neutral' && ALLOWED_NEUTRAL_EXTERNAL_CHECKS.has(key))
    return true
  if (check.conclusion === 'skipped' && ALLOWED_SKIPPED_EXTERNAL_CHECKS.has(key))
    return true
  return false
}

export function evaluateAutoMergeReadiness(input: AutoMergeInput): AutoMergeDecision {
  const blocked: string[] = []
  const pending: string[] = []

  if (input.state !== 'open')
    blocked.push(`PR state is ${input.state}, expected open`)
  if (input.draft)
    blocked.push('PR is a draft')
  if (input.baseRef !== 'main')
    blocked.push(`PR base branch is ${input.baseRef}, expected main`)
  if (input.headRef !== GOTRUE_UPGRADE_BRANCH)
    blocked.push(`PR head branch is ${input.headRef}, expected ${GOTRUE_UPGRADE_BRANCH}`)
  if (!input.headRepoFullName || input.headRepoFullName !== input.baseRepoFullName)
    blocked.push('PR head repository does not match base repository')

  for (const label of input.labels) {
    if (isOptOutLabel(label))
      blocked.push(`Opt-out label present: ${label}`)
  }

  if ((input.prBody ?? '').includes(MANUAL_REVIEW_PENDING_MARKER))
    blocked.push('PR is still completing manual-review setup (pending marker present)')

  // GitHub reports mergeableState === 'blocked' on every unapproved PR because active ruleset 18424248
  // ("Protect main branch") requires 1 approval with no required status checks; PERSONAL_ACCESS_TOKEN
  // bypasses that approval intentionally only after every automated gate below passes.
  if (input.mergeable === false || input.mergeableState === 'dirty')
    blocked.push('PR has merge conflicts')
  else if (input.mergeable === null && input.mergeableState === 'unknown')
    pending.push('GitHub is still computing PR mergeability')

  const diffResult = validateGoTrueUpgradeDiff(input.files)
  if (!diffResult.ok)
    blocked.push(diffResult.reason)

  if (input.requestedReviewers.length > 0)
    blocked.push(`Outstanding user review request(s): ${input.requestedReviewers.join(', ')}`)
  if (input.requestedTeams.length > 0)
    blocked.push(`Outstanding team review request(s): ${input.requestedTeams.join(', ')}`)

  blocked.push(...findBlockingReviews(input.reviews))

  const latestRequiredRuns = latestByKey(
    input.workflowRuns.filter(run =>
      run.event === 'pull_request'
      && run.path in REQUIRED_WORKFLOW_JOBS
      && matchesTargetPrIntegration(run, input),
    ),
    run => `${run.path}:${run.event}`,
  )
  const latestRuns = latestByKey(input.workflowRuns, run => `${run.path}:${run.event}`)
  const testsPrRun = latestRequiredRuns.get('.github/workflows/tests.yml:pull_request')
  const testsPrSucceeded = testsPrRun?.status === 'completed' && testsPrRun.conclusion === 'success'

  let requiredWorkflowsPassed = true
  if (diffResult.ok && !hasVerifiedUpgradeBodyMarker(input.prBody, diffResult.fromVersion, diffResult.toVersion)) {
    requiredWorkflowsPassed = false
    pending.push(`PR body does not record verified migration check for ${diffResult.fromVersion}...${diffResult.toVersion}; waiting for upgrade reconciliation`)
  }
  if (input.mergeableState === 'behind' || !Number.isInteger(input.baseBehindBy) || input.baseBehindBy !== 0) {
    requiredWorkflowsPassed = false
    pending.push(`PR head ${input.headSha.slice(0, 7)} does not contain the latest ${input.baseRef} (behind_by=${input.baseBehindBy}, mergeable_state=${input.mergeableState}); waiting for refresh and fresh CI`)
  }

  for (const [workflowPath, requiredJobs] of Object.entries(REQUIRED_WORKFLOW_JOBS)) {
    const run = latestRequiredRuns.get(`${workflowPath}:pull_request`)
    if (!run) {
      requiredWorkflowsPassed = false
      pending.push(`Required workflow ${workflowPath} (pull_request) matching PR #${input.prNumber} base ${input.baseSha.slice(0, 7)} has not run`)
      continue
    }
    if (run.status !== 'completed') {
      requiredWorkflowsPassed = false
      pending.push(`Required workflow ${workflowPath} is ${run.status}`)
      continue
    }
    if (run.conclusion !== 'success') {
      requiredWorkflowsPassed = false
      blocked.push(`Required workflow ${workflowPath} finished with ${run.conclusion ?? 'unknown'}`)
      continue
    }

    const jobsByName = new Map((run.jobs ?? []).map(job => [job.name, job]))
    for (const jobName of requiredJobs) {
      const job = jobsByName.get(jobName)
      if (!job) {
        requiredWorkflowsPassed = false
        pending.push(`Required job "${jobName}" missing in ${workflowPath}`)
      }
      else if (job.status !== 'completed') {
        requiredWorkflowsPassed = false
        pending.push(`Required job "${jobName}" in ${workflowPath} is ${job.status}`)
      }
      else if (job.conclusion !== 'success') {
        requiredWorkflowsPassed = false
        blocked.push(`Required job "${jobName}" in ${workflowPath} finished with ${job.conclusion ?? 'unknown'}`)
      }
    }
  }

  const latestDeepSec = latestByKey(
    findMatchingDeepSecRuns(input.workflowRuns, input),
    run => `${run.path}:${run.event}`,
  ).get(`${DEEPSEC_WORKFLOW_PATH}:pull_request_target`)
  if (latestDeepSec) {
    if (latestDeepSec.status !== 'completed') {
      pending.push(`Workflow ${DEEPSEC_WORKFLOW_PATH}:pull_request_target is ${latestDeepSec.status}`)
    }
    else if (!isAcceptableWorkflowConclusion(latestDeepSec)) {
      blocked.push(`Workflow ${DEEPSEC_WORKFLOW_PATH}:pull_request_target finished with ${latestDeepSec.conclusion ?? 'unknown'}`)
    }
  }
  else if (input.deepSecWorkflowPresent) {
    pending.push(`Required security workflow ${DEEPSEC_WORKFLOW_PATH} has not reported a matching run yet`)
  }

  for (const [key, run] of latestRuns.entries()) {
    if (IGNORED_WORKFLOW_PATHS.has(run.path))
      continue
    if (
      run.path === '.github/workflows/tests.yml'
      && run.event === 'push'
      && run.status === 'completed'
      && run.conclusion === 'skipped'
      && testsPrSucceeded
    )
      continue
    if (run.path in REQUIRED_WORKFLOW_JOBS && run.event === 'pull_request')
      continue
    if (run.path === DEEPSEC_WORKFLOW_PATH && run.event === 'pull_request_target')
      continue
    if (run.status !== 'completed')
      pending.push(`Workflow ${key} is ${run.status}`)
    else if (!isAcceptableWorkflowConclusion(run))
      blocked.push(`Workflow ${key} finished with ${run.conclusion ?? 'unknown'}`)
  }

  const externalRuns = latestByKey(
    input.checkRuns.filter(run => run.appSlug !== 'github-actions'),
    run => `${run.appSlug ?? 'unknown'}:${run.name}`,
  )
  for (const check of externalRuns.values()) {
    if (check.status !== 'completed')
      pending.push(`External check "${check.name}" is ${check.status}`)
    else if (!isAcceptableExternalCheckConclusion(check))
      blocked.push(`External check "${check.name}" finished with ${check.conclusion ?? 'unknown'}`)
  }

  if (input.commitStatusSummary && input.commitStatusSummary.totalCount > 0) {
    if (input.commitStatusSummary.state === 'pending')
      pending.push('Combined commit status is pending')
    else if (input.commitStatusSummary.state === 'failure' || input.commitStatusSummary.state === 'error')
      blocked.push(`Combined commit status is ${input.commitStatusSummary.state}`)
  }

  for (const status of input.commitStatuses) {
    if (status.state === 'pending')
      pending.push(`Commit status "${status.context}" is pending`)
    else if (status.state === 'failure' || status.state === 'error')
      blocked.push(`Commit status "${status.context}" is ${status.state}`)
  }

  if (blocked.length > 0)
    return { state: 'blocked', reasons: blocked }
  if (pending.length > 0)
    return { state: 'pending', reasons: pending, requiredWorkflowsPassed }
  return { state: 'ready' }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

function githubHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'capgo-gotrue-automerge',
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

async function fetchGitHub(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  let lastError: unknown
  for (let attempt = 1; attempt <= FETCH_MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...githubHeaders(token), ...(init.headers ?? {}) },
      })
      if (response.status >= 500 && attempt < FETCH_MAX_ATTEMPTS) {
        await sleep(1000 * attempt)
        continue
      }
      return response
    }
    catch (error) {
      lastError = error
      if (attempt === FETCH_MAX_ATTEMPTS)
        throw error
      await sleep(1000 * attempt)
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Failed to fetch ${url}`)
}

async function fetchJson(url: string, token: string, init: RequestInit = {}): Promise<{ data: unknown, response: Response }> {
  const response = await fetchGitHub(url, token, init)
  if (!response.ok)
    throw new Error(`GitHub API ${url} failed: HTTP ${response.status} ${await response.text()}`)
  return { data: await response.json(), response }
}

async function fetchPaginated<T>(
  initialUrl: string,
  token: string,
  extract: (data: unknown) => T[],
): Promise<T[]> {
  const results: T[] = []
  let url: string | null = initialUrl
  while (url) {
    const { data, response } = await fetchJson(url, token)
    results.push(...extract(data))
    url = nextLink(response.headers.get('link'))
  }
  return results
}

interface RawWorkflowRun {
  id: number
  path: string
  event: string
  status: string
  conclusion: string | null
  head_sha?: string
  head_repository?: { full_name?: string | null } | null
  created_at?: string
  pull_requests?: Array<{
    number: number
    base?: { ref?: string, sha?: string }
    head?: { sha?: string }
  }>
}

function toPullRequestRefs(raw?: RawWorkflowRun['pull_requests']): WorkflowPullRequestRef[] {
  return (raw ?? [])
    .filter(pr => Boolean(pr.base?.ref && pr.base?.sha && pr.head?.sha))
    .map(pr => ({
      number: pr.number,
      baseRef: pr.base!.ref!,
      baseSha: pr.base!.sha!,
      headSha: pr.head!.sha!,
    }))
}

async function isWorkflowFilePresentAtBase(
  repo: string,
  path: string,
  baseSha: string,
  token: string,
): Promise<boolean> {
  const url = `${GITHUB_API_BASE}/repos/${repo}/contents/${path}?ref=${encodeURIComponent(baseSha)}`
  const response = await fetchGitHub(url, token)
  if (response.status === 404)
    return false
  if (response.ok)
    return true
  throw new Error(`GitHub API ${url} failed: HTTP ${response.status} ${await response.text()}`)
}

async function fetchDeepSecRunsForPr(
  repo: string,
  targetRef: { prNumber: number, baseRef: string, baseSha: string, headSha: string, baseRepoFullName: string },
  token: string,
): Promise<{ present: boolean, runs: RawWorkflowRun[] }> {
  const matchesTarget = (run: RawWorkflowRun) =>
    matchesTargetPrIntegration({
      headSha: run.head_sha,
      headRepositoryFullName: run.head_repository?.full_name ?? null,
      pullRequests: toPullRequestRefs(run.pull_requests),
    }, targetRef)

  // Although GitHub runs pull_request_target against the base branch (GITHUB_SHA), the Actions REST API
  // sets workflow_run.head_sha to the triggering PR head (for both success and startup_failure runs) and
  // keeps it immutable even when pull_requests[].head.sha updates on later pushes.
  const byHeadUrl = `${GITHUB_API_BASE}/repos/${repo}/actions/workflows/deepsec.yml/runs?event=pull_request_target&head_sha=${encodeURIComponent(targetRef.headSha)}&per_page=100`
  try {
    const matchedByHead: RawWorkflowRun[] = []
    let url: string | null = byHeadUrl
    while (url) {
      const { data, response } = await fetchJson(url, token)
      const batch = (data as { workflow_runs?: RawWorkflowRun[] }).workflow_runs ?? []
      matchedByHead.push(...batch.filter(matchesTarget))
      url = nextLink(response.headers.get('link'))
    }
    return { present: true, runs: matchedByHead }
  }
  catch (error) {
    if (error instanceof Error && error.message.includes('HTTP 404')) {
      const presentAtBase = await isWorkflowFilePresentAtBase(repo, DEEPSEC_WORKFLOW_PATH, targetRef.baseSha, token)
      return { present: presentAtBase, runs: [] }
    }
    throw error
  }
}

async function fetchCombinedCommitStatuses(
  repo: string,
  sha: string,
  token: string,
): Promise<{ statuses: CommitStatusInfo[], summary: CommitStatusSummary }> {
  const statuses: CommitStatusInfo[] = []
  let summary: CommitStatusSummary = { state: 'pending', totalCount: 0 }
  let url: string | null = `${GITHUB_API_BASE}/repos/${repo}/commits/${encodeURIComponent(sha)}/status?per_page=100`
  let first = true
  while (url) {
    const { data, response } = await fetchJson(url, token)
    const payload = data as {
      state?: CommitStatusSummary['state']
      total_count?: number
      statuses?: Array<{ context: string, state: CommitStatusInfo['state'] }>
    }
    if (first) {
      summary = {
        state: payload.state ?? 'pending',
        totalCount: payload.total_count ?? 0,
      }
      first = false
    }
    for (const status of payload.statuses ?? [])
      statuses.push({ context: status.context, state: status.state })
    url = nextLink(response.headers.get('link'))
  }
  return { statuses, summary }
}

export interface GitHubPr {
  number: number
  title: string
  body?: string | null
  state: string
  draft: boolean
  created_at: string
  mergeable: boolean | null
  mergeable_state: string
  labels: Array<{ name: string }>
  base: { ref: string, sha: string, repo: { full_name: string } }
  head: { ref: string, sha: string, repo: { full_name: string } | null }
}

async function findTargetPr(repo: string, prNumber: number | null, token: string): Promise<GitHubPr | null> {
  if (prNumber !== null) {
    const { data } = await fetchJson(`${GITHUB_API_BASE}/repos/${repo}/pulls/${prNumber}`, token)
    return data as GitHubPr
  }
  const [owner] = repo.split('/')
  const url = `${GITHUB_API_BASE}/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${GOTRUE_UPGRADE_BRANCH}`)}&base=main`
  const { data } = await fetchJson(url, token)
  const prs = data as Array<{ number: number }>
  if (prs.length === 0)
    return null
  const detail = await fetchJson(`${GITHUB_API_BASE}/repos/${repo}/pulls/${prs[0].number}`, token)
  return detail.data as GitHubPr
}

export async function buildAutoMergeInput(repo: string, pr: GitHubPr, token: string): Promise<AutoMergeInput> {
  const sha = pr.head.sha
  const targetRef = {
    prNumber: pr.number,
    baseRef: pr.base.ref,
    baseSha: pr.base.sha,
    headSha: sha,
    baseRepoFullName: pr.base.repo.full_name,
  }
  const [files, reviewsRaw, requestedResp, workflowRunsRaw, deepSecResult, checkRunsRaw, statusResult, baseBehindBy] = await Promise.all([
    fetchPaginated<PullRequestFile>(
      `${GITHUB_API_BASE}/repos/${repo}/pulls/${pr.number}/files?per_page=100`,
      token,
      data => data as PullRequestFile[],
    ),
    fetchPaginated<{ user: { login: string } | null, state: string, submitted_at: string | null }>(
      `${GITHUB_API_BASE}/repos/${repo}/pulls/${pr.number}/reviews?per_page=100`,
      token,
      data => data as Array<{ user: { login: string } | null, state: string, submitted_at: string | null }>,
    ),
    fetchJson(`${GITHUB_API_BASE}/repos/${repo}/pulls/${pr.number}/requested_reviewers`, token),
    fetchPaginated<RawWorkflowRun>(
      `${GITHUB_API_BASE}/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100`,
      token,
      data => (data as { workflow_runs?: RawWorkflowRun[] }).workflow_runs ?? [],
    ),
    fetchDeepSecRunsForPr(repo, targetRef, token),
    fetchPaginated<{ id: number, name: string, app?: { slug?: string | null } | null, status: string, conclusion: string | null }>(
      `${GITHUB_API_BASE}/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100`,
      token,
      data => (data as { check_runs?: Array<{ id: number, name: string, app?: { slug?: string | null } | null, status: string, conclusion: string | null }> }).check_runs ?? [],
    ),
    fetchCombinedCommitStatuses(repo, sha, token),
    // Compare with the live base branch: pr.base.sha is recorded when the PR is synchronized and does not
    // follow the branch, so comparing with it always reports 0.
    fetchBranchBehindBy(repo, pr.base.ref, pr.head.sha, token),
  ])

  const runsById = new Map<number, RawWorkflowRun>()
  for (const run of [...workflowRunsRaw, ...deepSecResult.runs])
    runsById.set(run.id, run)
  const mergedRuns = [...runsById.values()]

  const latestRequiredRuns = latestByKey(
    mergedRuns.filter(run =>
      run.event === 'pull_request'
      && run.path in REQUIRED_WORKFLOW_JOBS
      && matchesTargetPrIntegration({
        headSha: run.head_sha,
        headRepositoryFullName: run.head_repository?.full_name ?? null,
        pullRequests: toPullRequestRefs(run.pull_requests),
      }, targetRef),
    ),
    run => `${run.path}:${run.event}`,
  )
  const jobsByRunId = new Map<number, WorkflowJobInfo[]>()
  await Promise.all([...latestRequiredRuns.values()].map(async (run) => {
    const jobs = await fetchPaginated<WorkflowJobInfo>(
      `${GITHUB_API_BASE}/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
      token,
      data => (data as { jobs?: WorkflowJobInfo[] }).jobs ?? [],
    )
    jobsByRunId.set(run.id, jobs)
  }))

  const jobCountByRunId = new Map<number, number>()
  const latestDeepSec = latestByKey(
    mergedRuns.filter(run =>
      run.path === DEEPSEC_WORKFLOW_PATH
      && run.event === 'pull_request_target'
      && matchesTargetPrIntegration({
        headSha: run.head_sha,
        headRepositoryFullName: run.head_repository?.full_name ?? null,
        pullRequests: toPullRequestRefs(run.pull_requests),
      }, targetRef),
    ),
    run => `${run.path}:${run.event}`,
  ).get(`${DEEPSEC_WORKFLOW_PATH}:pull_request_target`)
  if (latestDeepSec?.conclusion === 'startup_failure') {
    const { data } = await fetchJson(`${GITHUB_API_BASE}/repos/${repo}/actions/runs/${latestDeepSec.id}/jobs?per_page=1`, token)
    const jobCount = parseWorkflowRunJobCount(data)
    if (jobCount !== undefined)
      jobCountByRunId.set(latestDeepSec.id, jobCount)
  }

  const requestedBody = requestedResp.data as { users?: Array<{ login: string }>, teams?: Array<{ slug: string }> }

  return {
    prNumber: pr.number,
    baseSha: pr.base.sha,
    headSha: pr.head.sha,
    prBody: pr.body ?? null,
    baseBehindBy,
    state: pr.state,
    draft: pr.draft,
    baseRef: pr.base.ref,
    headRef: pr.head.ref,
    baseRepoFullName: pr.base.repo.full_name,
    headRepoFullName: pr.head.repo?.full_name ?? null,
    labels: pr.labels.map(label => label.name),
    mergeable: pr.mergeable,
    mergeableState: pr.mergeable_state,
    files,
    reviews: reviewsRaw
      .filter(review => Boolean(review.user?.login))
      .map(review => ({ login: review.user!.login, state: review.state, submittedAt: review.submitted_at })),
    requestedReviewers: (requestedBody.users ?? []).map(user => user.login),
    requestedTeams: (requestedBody.teams ?? []).map(team => team.slug),
    workflowRuns: mergedRuns.map(run => ({
      id: run.id,
      path: run.path,
      event: run.event,
      status: run.status,
      conclusion: run.conclusion,
      headSha: run.head_sha,
      headRepositoryFullName: run.head_repository?.full_name ?? null,
      jobs: jobsByRunId.get(run.id),
      jobCount: jobCountByRunId.get(run.id),
      pullRequests: toPullRequestRefs(run.pull_requests),
    })),
    deepSecWorkflowPresent: deepSecResult.present,
    checkRuns: checkRunsRaw.map(run => ({
      id: run.id,
      name: run.name,
      appSlug: run.app?.slug ?? null,
      status: run.status,
      conclusion: run.conclusion,
    })),
    commitStatuses: statusResult.statuses,
    commitStatusSummary: statusResult.summary,
  }
}

interface CliArgs {
  repo: string
  prNumber: number | null
  waitSeconds: number
  pollIntervalSeconds: number
  dryRun: boolean
}

function parseArgs(argv: string[]): CliArgs {
  let repo = process.env.GITHUB_REPOSITORY ?? 'Cap-go/capgo.app'
  let prNumber: number | null = null
  let waitSeconds = 0
  let pollIntervalSeconds = 20
  let dryRun = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--repo') {
      repo = argv[++i] ?? ''
      if (!repo || !repo.includes('/'))
        throw new Error('--repo must be owner/name')
    }
    else if (arg === '--pr') {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value <= 0)
        throw new Error('--pr must be a positive integer')
      prNumber = value
    }
    else if (arg === '--wait-seconds') {
      const value = Number(argv[++i])
      if (!Number.isFinite(value) || value < 0)
        throw new Error('--wait-seconds must be a non-negative number')
      waitSeconds = value
    }
    else if (arg === '--poll-interval-seconds') {
      const value = Number(argv[++i])
      if (!Number.isFinite(value) || value <= 0)
        throw new Error('--poll-interval-seconds must be a positive number')
      pollIntervalSeconds = value
    }
    else if (arg === '--dry-run') {
      dryRun = true
    }
    else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }

  return { repo, prNumber, waitSeconds, pollIntervalSeconds, dryRun }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const token = process.env.GH_TOKEN
  if (!token)
    throw new Error('GH_TOKEN is required')

  const deadline = Date.now() + args.waitSeconds * 1000
  while (true) {
    const pr = await findTargetPr(args.repo, args.prNumber, token)
    if (!pr) {
      console.log(`No open PR found on ${GOTRUE_UPGRADE_BRANCH}.`)
      return
    }
    if (pr.state !== 'open') {
      console.log(`PR #${pr.number} is ${pr.state}; nothing to merge.`)
      return
    }

    const input = await buildAutoMergeInput(args.repo, pr, token)
    const decision = evaluateAutoMergeReadiness(input)

    if (decision.state === 'blocked') {
      console.log(`PR #${pr.number} is blocked from auto-merge:`)
      for (const reason of decision.reasons)
        console.log(`- ${reason}`)
      return
    }

    if (decision.state === 'ready') {
      if (args.dryRun) {
        console.log(`PR #${pr.number} (${pr.head.sha}) is ready to squash-merge (dry-run).`)
        return
      }
      // Re-fetch PR target and recompute full readiness immediately before submitting the merge request.
      const fresh = await findTargetPr(args.repo, pr.number, token)
      if (
        !fresh
        || fresh.state !== 'open'
        || fresh.draft
        || fresh.head.sha !== pr.head.sha
        || fresh.base.ref !== pr.base.ref
        || fresh.base.sha !== pr.base.sha
      ) {
        console.log(`PR #${pr.number} target or state changed before merge; aborting.`)
        return
      }
      const freshDecision = evaluateAutoMergeReadiness(await buildAutoMergeInput(args.repo, fresh, token))
      if (freshDecision.state !== 'ready') {
        console.log(`PR #${pr.number} is no longer ready immediately before merge (${freshDecision.state}):`)
        for (const reason of freshDecision.reasons)
          console.log(`- ${reason}`)
        return
      }
      const mergeResponse = await fetch(`${GITHUB_API_BASE}/repos/${args.repo}/pulls/${pr.number}/merge`, {
        method: 'PUT',
        headers: { ...githubHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          merge_method: 'squash',
          sha: pr.head.sha,
          commit_title: `${pr.title} (#${pr.number})`,
        }),
      })
      if (mergeResponse.status === 405 || mergeResponse.status === 409) {
        const body = await mergeResponse.text()
        throw new Error(`Merge conflict or not mergeable for PR #${pr.number} (HTTP ${mergeResponse.status}): ${body}`)
      }
      if (!mergeResponse.ok) {
        const body = await mergeResponse.text()
        throw new Error(`Failed to merge PR #${pr.number}: HTTP ${mergeResponse.status} ${body}`)
      }
      console.log(`Merged PR #${pr.number} (${pr.head.sha}) with squash.`)
      return
    }

    console.log(`PR #${pr.number} is waiting on checks:`)
    for (const reason of decision.reasons)
      console.log(`- ${reason}`)

    // Do not spend runner time waiting on required workflows; workflow_run will re-trigger when they finish.
    if (!decision.requiredWorkflowsPassed || Date.now() >= deadline)
      return

    await sleep(args.pollIntervalSeconds * 1000)
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
