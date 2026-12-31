import { execFileSync } from 'node:child_process'
import process from 'node:process'

export type Component = 'capgo' | 'cli' | 'notifications'
export type ReleaseAs = 'patch' | 'minor' | 'major'
type GitRunner = (args: string[]) => string

export interface PendingReleaseScope {
  base: string | null
  releaseAs: ReleaseAs
  shouldRelease: boolean
}

const capgoRootMatchers = [
  /^package\.json$/,
  /^bun\.lock$/,
  /^\.npmrc$/,
  /^\.typos\.toml$/,
  /^bunfig\.toml$/,
  /^tsconfig\.json$/,
  /^vitest\.config\.ts$/,
  /^vitest\.config\.unit\.ts$/,
  /^vitest\.config\.cloudflare\.ts$/,
  /^vitest\.config\.cloudflare-plugin\.ts$/,
]

export const componentMatchers: Record<Component, RegExp[]> = {
  capgo: [
    ...capgoRootMatchers,
    /^\.github\/workflows\/build_and_deploy\.yml$/,
    /^\.github\/workflows\/build_mobile_ios\.yml$/,
    /^scripts\/(deploy-scope|deploy-state|deployment-state|resolve-deploy-tag|release-scope|native-release)\.ts$/,
    /^scripts\/push-release-migrations\.sh$/,
    /^scripts\/ops\/top_queries_concurrent_indexes\.sql$/,
    /^aliproxy\//,
    /^android\//,
    /^assets\//,
    /^cloudflare_workers\//,
    /^scripts\/snippet\//,
    /^cli\/src\/ai\/sse\.ts$/,
    /^cli\/src\/mcp\/(skill-catalog\.ts|skills\.generated\.json)$/,
    /^configs\.json$/,
    /^icons\//,
    /^index\.html$/,
    /^internal\//,
    /^ionic\.config\.json$/,
    /^ios\//,
    /^jean\.json$/,
    /^messages\//,
    /^public\//,
    /^scriptable\//,
    /^scripts\/ensure-native-notification-queues\.ts$/,
    /^scripts\/ensure-r2-inventory-queues\.ts$/,
    /^shared\//,
    /^sql\//,
    /^src\//,
    /^backend\//,
    /^capacitor\.config\.ts$/,
    /^vite\.config\.mts$/,
  ],
  cli: [
    /^cli\/src\//,
    /^cli\/skills\/[^/]+\/SKILL\.md$/,
    /^cli\/skills\/(?!.*\.(md|mdx)$)/,
    /^cli\/package\.json$/,
    /^cli\/build\.mjs$/,
    /^cli\/tsconfig\.json$/,
    /^cli\/\.npmrc$/,
  ],
  notifications: [
    // Match build inputs and shipped native files. README edits ship with
    // the next plugin release and must not trigger a native app rebuild.
    /^packages\/capacitor-notifications\/(?:package\.json|tsconfig\.json|Package\.swift|[^/]+\.podspec)$/,
    /^packages\/capacitor-notifications\/src\/.+\.ts$/,
    /^packages\/capacitor-notifications\/(?:ios\/Sources|android\/src\/main)\//,
    /^packages\/capacitor-notifications\/android\/(?:build\.gradle(?:\.kts)?|gradle\.properties|consumer-rules\.pro)$/,
  ],
}

const COMMIT_RECORD_MARKER = '/COMMIT//'
const GIT_LOG_FORMAT = `tformat:${COMMIT_RECORD_MARKER}%x00%H%x00%s%x00%b`
const GIT_LOG_BASE_ARGS = [
  'log',
  '--reverse',
  '--root',
  '--cc',
  '--no-renames',
  '--name-only',
  '-z',
  `--format=${GIT_LOG_FORMAT}`,
] as const

export interface CommitLogEntry {
  sha: string
  subject: string
  body: string
  files: string[]
}

function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function isDescribeWithoutMatchingTag(error: unknown): boolean {
  if (!(error instanceof Error))
    return false

  const stderr = typeof (error as NodeJS.ErrnoException & { stderr?: string }).stderr === 'string'
    ? (error as NodeJS.ErrnoException & { stderr: string }).stderr
    : ''
  const message = `${error.message}\n${stderr}`
  return /no names found|no tags can describe|no tags exactly match|not enough tags|not a valid object name/i.test(message)
}

export function parseBatchedGitLog(output: string): CommitLogEntry[] {
  if (!output)
    return []

  const tokens = output.split('\0')
  const entries: CommitLogEntry[] = []
  let i = 0

  while (i < tokens.length) {
    if (tokens[i] === '') {
      i++
      continue
    }

    if (tokens[i] !== COMMIT_RECORD_MARKER) {
      throw new Error(`Unexpected git log token at index ${i}: ${JSON.stringify(tokens[i])}`)
    }

    const sha = (tokens[i + 1] ?? '').trim()
    const subject = (tokens[i + 2] ?? '').trim()
    const body = (tokens[i + 3] ?? '').trim()
    i += 4

    const files: string[] = []
    let isFirstFileToken = true
    while (i < tokens.length && tokens[i] !== COMMIT_RECORD_MARKER) {
      const token = tokens[i]
      i++
      if (!token) {
        // Combined diffs (`--cc`) on merge commits emit a NUL before paths instead of `\n`.
        isFirstFileToken = false
        continue
      }
      // Non-merge commits in `git log -z --name-only` prefix the first path with a single `\n`.
      const filePath = isFirstFileToken && token.startsWith('\n') ? token.slice(1) : token
      isFirstFileToken = false
      if (filePath)
        files.push(filePath)
    }

    entries.push({ sha, subject, body, files })
  }

  return entries
}

function getCommitRangeArgs(before: string, after: string, run: GitRunner = runGit): string[] {
  const isZero = before === '' || /^0+$/.test(before)

  if (!isZero) {
    return [`${before}..${after}`]
  }

  const parents = run(['rev-list', '--parents', '-n', '1', after]).split(' ')
  if (parents.length > 1) {
    return [`${after}^..${after}`]
  }

  return ['-n', '1', after]
}

function getCommitEntries(rangeArgs: string[], run: GitRunner = runGit): CommitLogEntry[] {
  // A rename out of a shipped directory removes a release input (`--no-renames` keeps both paths).
  // `--root` includes root-commit additions and `--cc` matches `git show` merge-commit semantics.
  const output = run([...GIT_LOG_BASE_ARGS, ...rangeArgs])
  return parseBatchedGitLog(output)
}

export function matchesComponent(component: Component, files: string[]): boolean {
  return files.some(file => componentMatchers[component].some(pattern => pattern.test(file)))
}

export function getSeverity(subject: string, body: string): number {
  const normalizedSubject = subject.trim()
  const conventionalMatch = normalizedSubject.match(/^([a-z]+)(\([^)]+\))?(!)?:/)
  const hasBreakingChange = body.includes('BREAKING CHANGE:') || conventionalMatch?.[3] === '!'

  if (hasBreakingChange) {
    return 3
  }

  if (conventionalMatch?.[1] === 'feat') {
    return 2
  }

  return 1
}

export function toReleaseAs(severity: number): ReleaseAs {
  if (severity >= 3) {
    return 'major'
  }

  if (severity === 2) {
    return 'minor'
  }

  return 'patch'
}

function resolveCommitEntriesScope(component: Component, commits: CommitLogEntry[]) {
  let shouldRelease = false
  let highestSeverity = 0

  for (const commit of commits) {
    if (!matchesComponent(component, commit.files)) {
      continue
    }

    const subject = commit.subject.trim()
    if (subject.startsWith('chore(auto-sync):'))
      continue

    shouldRelease = true
    highestSeverity = Math.max(highestSeverity, getSeverity(subject, commit.body))
  }

  return {
    shouldRelease,
    releaseAs: shouldRelease ? capReleaseAs(component, toReleaseAs(highestSeverity)) : 'patch' as ReleaseAs,
  }
}

/**
 * Capacitor plugins keep their major version equal to the Capacitor major they
 * target (8.x.y for Capacitor 8), so a breaking change only bumps the minor.
 * The major moves by hand together with the Capacitor upgrade.
 */
export function capReleaseAs(component: Component, releaseAs: ReleaseAs): ReleaseAs {
  if (component === 'notifications' && releaseAs === 'major')
    return 'minor'
  return releaseAs
}

export function resolveReleaseScope(component: Component, before: string, after: string, run: GitRunner = runGit) {
  const rangeArgs = getCommitRangeArgs(before, after, run)
  const commits = getCommitEntries(rangeArgs, run)

  return resolveCommitEntriesScope(component, commits)
}

export function resolvePendingReleaseScope(
  component: Component,
  after: string,
  run: GitRunner = runGit,
): PendingReleaseScope {
  // Old prerelease (alpha) tags stay in the repository; the baseline is the last stable tag.
  const describeArgs = [
    'describe',
    '--tags',
    '--match',
    `${component}-[0-9]*`,
    '--exclude',
    `${component}-*-alpha.*`,
    '--abbrev=0',
    after,
  ]

  let base: string | null = null
  try {
    base = run(describeArgs) || null
  }
  catch (error) {
    if (!isDescribeWithoutMatchingTag(error))
      throw error
    base = null
  }

  const range = base ? `${base}..${after}` : after
  const commits = getCommitEntries([range], run)
  const scope = resolveCommitEntriesScope(component, commits)

  return {
    base,
    ...scope,
  }
}

if (import.meta.main) {
  const componentArg = process.argv[2]
  const modeOrBefore = process.argv[3] ?? ''
  const after = process.argv[4] ?? 'HEAD'

  if (componentArg !== 'capgo' && componentArg !== 'cli' && componentArg !== 'notifications') {
    console.error('Usage: bun scripts/release-scope.ts <capgo|cli|notifications> [--latest-stable|before] [after]')
    process.exit(1)
  }

  const scope = modeOrBefore === '--latest-stable'
    ? resolvePendingReleaseScope(componentArg, after)
    : resolveReleaseScope(componentArg, modeOrBefore, after)

  if ('base' in scope)
    console.log(`base=${scope.base ?? ''}`)
  console.log(`should_release=${scope.shouldRelease}`)
  console.log(`release_as=${scope.releaseAs}`)
}
