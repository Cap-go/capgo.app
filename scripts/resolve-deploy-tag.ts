import { execFileSync } from 'node:child_process'
import process from 'node:process'

type GitRunner = (args: string[]) => string

export interface DeployTag {
  sha: string
  tag: string
}

const stableTagPattern = /^capgo-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
// Old prerelease (alpha) tags stay in the repository; they are never deployment targets.
const prereleaseTagPattern = /^capgo-\d+\.\d+\.\d+-/

function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function assertStableTag(tag: string): void {
  if (!stableTagPattern.test(tag))
    throw new Error(`Malformed Capgo deployment tag: ${tag}`)
}

function resolveTagSha(tag: string, run: GitRunner): string {
  const sha = run(['rev-list', '-n', '1', tag])
  if (!/^[0-9a-f]{40,64}$/i.test(sha))
    throw new Error(`Capgo deployment tag ${tag} did not resolve to a full commit SHA`)
  return sha
}

export function resolveDeployTag(
  tag: string,
  run: GitRunner = runGit,
): DeployTag {
  assertStableTag(tag)
  return { sha: resolveTagSha(tag, run), tag }
}

export function resolveLatestDeployTag(run: GitRunner = runGit): DeployTag {
  const output = run([
    'tag',
    '--list',
    'capgo-[0-9]*',
    '--sort=-version:refname',
    '--sort=-creatordate',
  ])
  const tag = output.split('\n').filter(Boolean).find(candidate => !prereleaseTagPattern.test(candidate))
  if (!tag)
    throw new Error('No stable Capgo deployment tag was found')

  assertStableTag(tag)
  return { sha: resolveTagSha(tag, run), tag }
}

export function assertCurrentDeployTag(
  tag: string,
  run: GitRunner = runGit,
): DeployTag {
  const target = resolveDeployTag(tag, run)
  const latest = resolveLatestDeployTag(run)

  if (latest.tag !== target.tag)
    throw new Error(`Deployment tag ${target.tag} is stale; current stable tag is ${latest.tag}`)

  return target
}

export function resolveAttemptDeployTag(tag: string, attempt: number, run: GitRunner = runGit): DeployTag {
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new Error('Invalid deployment attempt')
  assertStableTag(tag)
  return attempt > 1 ? resolveLatestDeployTag(run) : assertCurrentDeployTag(tag, run)
}

if (import.meta.main) {
  const mode = process.argv[2]
  const tag = process.argv[3]
  // Scheduled maintenance (no pushed tag) targets the latest stable production tag.
  if (mode === '--latest') {
    const latest = resolveLatestDeployTag()
    console.error(`Resolved latest deployment target: ${latest.tag} (${latest.sha})`)
    console.log(`deploy_tag=${latest.tag}`)
    console.log(`deploy_sha=${latest.sha}`)
    process.exit(0)
  }
  if ((mode !== '--resolve' && mode !== '--assert-current' && mode !== '--attempt') || !tag) {
    console.error('Usage: bun scripts/resolve-deploy-tag.ts [--resolve|--assert-current|--attempt] <capgo-tag> | --latest')
    process.exit(1)
  }

  const target = mode === '--attempt'
    ? resolveAttemptDeployTag(tag, Number(process.env.GITHUB_RUN_ATTEMPT))
    : mode === '--resolve'
      ? resolveDeployTag(tag)
      : assertCurrentDeployTag(tag)
  console.error(`${mode === '--resolve' ? 'Resolved' : 'Validated'} deployment target: ${target.tag} (${target.sha})`)
  if (mode === '--resolve' || mode === '--attempt') {
    console.log(`deploy_tag=${target.tag}`)
    console.log(`deploy_sha=${target.sha}`)
  }
}
