import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { getRepoStarStatus, starAllRepositories, starRepository } from '../src/github'

interface FakeGhLogEntry {
  args: string[]
  startMs: number
  endMs: number
  observedInFlight?: number
}

interface FakeGhScenario {
  /** Repositories reported as starred (lowercase `owner/name`). */
  starredRepos?: string[]
  /** Repositories reported as non-existent / NOT_FOUND (lowercase `owner/name`). */
  missingRepos?: string[]
  /** Force GraphQL star check to fail with an unexpected error to exercise REST fallback. */
  failGraphql?: boolean
  /** Return exit 4 (not logged in) for `repo view` / `auth status`. */
  unauthenticatedExit4?: boolean
  /** Return exit 1 + HTTP 401 Bad credentials for `repo view`. */
  unauthenticatedHttp401?: boolean
  /** Artificial delay in ms for `PUT /user/starred/...` calls to verify async concurrency. */
  putDelayMs?: number
}

const originalPath = process.env.PATH ?? ''
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function installFakeGh(scenario: FakeGhScenario): { logPath: string, readLogs: () => FakeGhLogEntry[] } {
  const dir = makeTempDir('capgo-fake-gh-')
  const logPath = join(dir, 'gh-log.jsonl')
  const configPath = join(dir, 'gh-config.json')
  writeFileSync(configPath, JSON.stringify(scenario))

  const script = `#!${process.execPath}
import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const args = process.argv.slice(2)
const cfg = JSON.parse(readFileSync(${JSON.stringify(configPath)}, 'utf8'))
const logPath = ${JSON.stringify(logPath)}
const inflightDir = ${JSON.stringify(join(dir, 'inflight'))}
const startMs = Date.now()

const starred = new Set((cfg.starredRepos ?? []).map(r => r.toLowerCase()))
const missing = new Set((cfg.missingRepos ?? []).map(r => r.toLowerCase()))

function finish(code, stdout = '', stderr = '', extra = {}) {
  if (stdout) process.stdout.write(stdout)
  if (stderr) process.stderr.write(stderr)
  appendFileSync(logPath, JSON.stringify({ args, startMs, endMs: Date.now(), ...extra }) + '\\n')
  process.exit(code)
}

if (args[0] === '--version') {
  finish(0, 'gh version 2.100.0\\n')
}

if (args[0] === 'auth' && args[1] === 'status') {
  if (cfg.unauthenticatedExit4 || cfg.unauthenticatedHttp401)
    finish(1, '', 'You are not logged into any GitHub hosts. Run gh auth login\\n')
  finish(0, 'Logged in to github.com\\n')
}

if (args[0] === 'repo' && args[1] === 'view') {
  if (cfg.unauthenticatedExit4) {
    finish(4, '', 'To get started with GitHub CLI, please run:  gh auth login\\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\\n')
  }
  if (cfg.unauthenticatedHttp401) {
    finish(1, '', 'HTTP 401: Bad credentials (https://api.github.com/graphql)\\nTry authenticating with:  gh auth login -h github.com\\n')
  }
  const repo = (args[2] ?? '').toLowerCase()
  if (missing.has(repo)) {
    finish(1, '', \`GraphQL: Could not resolve to a Repository with the name '\${args[2]}'. (repository)\\n\`)
  }
  finish(0, JSON.stringify({ viewerHasStarred: starred.has(repo) }) + '\\n')
}

if (args[0] === 'api' && args[1] === 'graphql') {
  if (cfg.failGraphql) {
    finish(1, JSON.stringify({ errors: [{ type: 'SERVICE_UNAVAILABLE', message: 'GraphQL down' }] }) + '\\n', 'gh: GraphQL down\\n')
  }
  const queryArg = args.find(a => a.startsWith('query=')) ?? ''
  const query = queryArg.slice('query='.length)
  const regex = /(r\\d+):\\s*repository\\(owner:\\s*"([^"]+)",\\s*name:\\s*"([^"]+)"\\)\\s*\\{\\s*viewerHasStarred\\s*\\}/g
  const data = {}
  const errors = []
  let match
  while ((match = regex.exec(query)) !== null) {
    const [, alias, owner, name] = match
    const key = \`\${owner}/\${name}\`.toLowerCase()
    if (missing.has(key)) {
      data[alias] = null
      errors.push({ type: 'NOT_FOUND', path: [alias], message: \`Could not resolve to a Repository with the name '\${owner}/\${name}'.\` })
    }
    else {
      data[alias] = { viewerHasStarred: starred.has(key) }
    }
  }
  if (errors.length > 0) {
    finish(1, JSON.stringify({ data, errors }) + '\\n', \`gh: \${errors[0].message}\\n\`)
  }
  finish(0, JSON.stringify({ data }) + '\\n')
}

if (args[0] === 'api' && args[1] === '-X' && args[2] === 'GET' && args[3]?.startsWith('/user/starred/')) {
  const repo = args[3].slice('/user/starred/'.length).toLowerCase()
  if (starred.has(repo))
    finish(0, '')
  finish(1, '', 'gh: Not Found (HTTP 404)\\n')
}

if (args[0] === 'api' && args[1] === '-X' && args[2] === 'PUT' && args[3]?.startsWith('/user/starred/')) {
  const delay = Number(cfg.putDelayMs ?? 0)
  let observedInFlight = 1
  if (delay > 0) {
    mkdirSync(inflightDir, { recursive: true })
    const marker = join(inflightDir, \`put-\${process.pid}-\${Math.random().toString(36).slice(2)}\`)
    writeFileSync(marker, '')
    try {
      await new Promise(resolve => setTimeout(resolve, Math.floor(delay / 2)))
      observedInFlight = readdirSync(inflightDir).length
      await new Promise(resolve => setTimeout(resolve, Math.ceil(delay / 2)))
    }
    finally {
      try { unlinkSync(marker) } catch {}
    }
  }
  const repo = args[3].slice('/user/starred/'.length).toLowerCase()
  if (missing.has(repo))
    finish(1, '', 'gh: Not Found (HTTP 404)\\n', { observedInFlight })
  finish(0, '', '', { observedInFlight })
}

finish(1, '', \`Unexpected fake gh args: \${args.join(' ')}\\n\`)
`

  const ghPath = join(dir, 'gh')
  writeFileSync(ghPath, script, 'utf8')
  chmodSync(ghPath, 0o755)
  process.env.PATH = `${dir}:${originalPath}`

  return {
    logPath,
    readLogs: () => {
      try {
        const raw = readFileSync(logPath, 'utf8').trim()
        if (!raw)
          return []
        return raw.split('\n').map(line => JSON.parse(line) as FakeGhLogEntry)
      }
      catch {
        return []
      }
    },
  }
}

afterEach(() => {
  process.env.PATH = originalPath
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('github.ts star performance optimizations', () => {
  test('starAllRepositories checks N repos with 1 GraphQL call instead of N REST calls', async () => {
    const repos = Array.from({ length: 25 }, (_, i) => `test-gql/repo-${i}`)
    const starredRepos = repos.slice(0, 20)
    const fake = installFakeGh({ starredRepos })

    const results = await starAllRepositories({
      repositories: repos,
      minDelayMs: 0,
      maxDelayMs: 0,
      maxConcurrency: 4,
    })

    const logs = fake.readLogs()
    const graphqlCalls = logs.filter(e => e.args[0] === 'api' && e.args[1] === 'graphql')
    const restGetCalls = logs.filter(e => e.args[0] === 'api' && e.args[2] === 'GET')
    const restPutCalls = logs.filter(e => e.args[0] === 'api' && e.args[2] === 'PUT')

    expect(graphqlCalls.length).toBe(1)
    expect(restGetCalls.length).toBe(0)
    expect(restPutCalls.length).toBe(5)

    expect(results.filter(r => r.status === 'already_starred').length).toBe(20)
    expect(results.filter(r => r.status === 'starred').length).toBe(5)
  })

  test('starAllRepositories handles partial GraphQL NOT_FOUND errors without REST fallback', async () => {
    const repos = ['test-partial/existing-starred', 'test-partial/missing-repo', 'test-partial/existing-unstarred']
    const fake = installFakeGh({
      starredRepos: ['test-partial/existing-starred'],
      missingRepos: ['test-partial/missing-repo'],
    })

    const results = await starAllRepositories({
      repositories: repos,
      minDelayMs: 0,
      maxDelayMs: 0,
    })

    const logs = fake.readLogs()
    const graphqlCalls = logs.filter(e => e.args[0] === 'api' && e.args[1] === 'graphql')
    const restGetCalls = logs.filter(e => e.args[0] === 'api' && e.args[2] === 'GET')

    expect(graphqlCalls.length).toBe(1)
    expect(restGetCalls.length).toBe(0)

    const byRepo = new Map(results.map(r => [r.repository, r.status]))
    expect(byRepo.get('test-partial/existing-starred')).toBe('already_starred')
    expect(byRepo.get('test-partial/existing-unstarred')).toBe('starred')
    expect(byRepo.get('test-partial/missing-repo')).toBe('failed')
  })

  test('starAllRepositories falls back cleanly to REST GET checks on GraphQL error', async () => {
    const repos = ['test-fallback/r1', 'test-fallback/r2', 'test-fallback/r3', 'test-fallback/r4']
    const fake = installFakeGh({
      starredRepos: ['test-fallback/r1', 'test-fallback/r3'],
      failGraphql: true,
    })

    const results = await starAllRepositories({
      repositories: repos,
      minDelayMs: 0,
      maxDelayMs: 0,
    })

    const logs = fake.readLogs()
    const graphqlCalls = logs.filter(e => e.args[0] === 'api' && e.args[1] === 'graphql')
    const restGetCalls = logs.filter(e => e.args[0] === 'api' && e.args[2] === 'GET')
    const restPutCalls = logs.filter(e => e.args[0] === 'api' && e.args[2] === 'PUT')

    expect(graphqlCalls.length).toBe(1)
    expect(restGetCalls.length).toBe(4)
    expect(restPutCalls.length).toBe(2)

    const byRepo = new Map(results.map(r => [r.repository, r.status]))
    expect(byRepo.get('test-fallback/r1')).toBe('already_starred')
    expect(byRepo.get('test-fallback/r2')).toBe('starred')
    expect(byRepo.get('test-fallback/r3')).toBe('already_starred')
    expect(byRepo.get('test-fallback/r4')).toBe('starred')
  })

  test('starAllRepositories runs PUT star commands with true async concurrency', async () => {
    const repos = Array.from({ length: 8 }, (_, i) => `test-concurrency/repo-${i}`)
    const putDelayMs = 200
    const fake = installFakeGh({ putDelayMs })

    const results = await starAllRepositories({
      repositories: repos,
      minDelayMs: 0,
      maxDelayMs: 0,
      maxConcurrency: 4,
    })

    expect(results.every(r => r.status === 'starred')).toBe(true)

    const putLogs = fake.readLogs().filter(e => e.args[0] === 'api' && e.args[2] === 'PUT')
    expect(putLogs.length).toBe(8)

    // Both independent checks prove true overlapping subprocesses:
    // 1) In-flight marker count observed while PUT processes are actively running.
    // 2) Interval overlap peak across recorded [startMs, endMs].
    // Synchronous spawnSync would strictly yield 1 for both.
    const maxObservedInFlight = Math.max(...putLogs.map(e => e.observedInFlight ?? 1))
    const events: Array<{ time: number, delta: number }> = []
    for (const entry of putLogs) {
      events.push({ time: entry.startMs, delta: 1 })
      events.push({ time: entry.endMs, delta: -1 })
    }
    events.sort((a, b) => a.time - b.time || a.delta - b.delta)
    let active = 0
    let peakConcurrency = 0
    for (const ev of events) {
      active += ev.delta
      if (active > peakConcurrency)
        peakConcurrency = active
    }

    expect(maxObservedInFlight).toBeGreaterThanOrEqual(2)
    expect(peakConcurrency).toBeGreaterThanOrEqual(2)
  })

  test('getRepoStarStatus resolves starred in a single gh call', async () => {
    const fake = installFakeGh({ starredRepos: ['test-status/starred-repo'] })
    const status = await getRepoStarStatus('test-status/starred-repo')

    expect(status).toEqual({
      repository: 'test-status/starred-repo',
      ghInstalled: true,
      ghLoggedIn: true,
      repositoryExists: true,
      starred: true,
    })
    expect(fake.readLogs().length).toBe(1)
    expect(fake.readLogs()[0].args).toEqual(['repo', 'view', 'test-status/starred-repo', '--json', 'viewerHasStarred'])
  })

  test('getRepoStarStatus resolves unstarred in a single gh call', async () => {
    const fake = installFakeGh({})
    const status = await getRepoStarStatus('test-status/unstarred-repo')

    expect(status).toEqual({
      repository: 'test-status/unstarred-repo',
      ghInstalled: true,
      ghLoggedIn: true,
      repositoryExists: true,
      starred: false,
    })
    expect(fake.readLogs().length).toBe(1)
  })

  test('getRepoStarStatus distinguishes missing repo in a single gh call', async () => {
    const fake = installFakeGh({ missingRepos: ['test-status/does-not-exist'] })
    const status = await getRepoStarStatus('test-status/does-not-exist')

    expect(status).toEqual({
      repository: 'test-status/does-not-exist',
      ghInstalled: true,
      ghLoggedIn: true,
      repositoryExists: false,
      starred: false,
    })
    expect(fake.readLogs().length).toBe(1)
  })

  test('getRepoStarStatus distinguishes unauthenticated (exit 4 and HTTP 401) in a single gh call', async () => {
    const fakeExit4 = installFakeGh({ unauthenticatedExit4: true })
    const status4 = await getRepoStarStatus('test-status/auth-exit4')

    expect(status4).toEqual({
      repository: 'test-status/auth-exit4',
      ghInstalled: true,
      ghLoggedIn: false,
      repositoryExists: false,
      starred: false,
    })
    expect(fakeExit4.readLogs().length).toBe(1)

    const fake401 = installFakeGh({ unauthenticatedHttp401: true })
    const status401 = await getRepoStarStatus('test-status/auth-401')

    expect(status401).toEqual({
      repository: 'test-status/auth-401',
      ghInstalled: true,
      ghLoggedIn: false,
      repositoryExists: false,
      starred: false,
    })
    expect(fake401.readLogs().length).toBe(1)
  })

  test('getRepoStarStatus detects missing gh binary cleanly', async () => {
    const emptyBinDir = makeTempDir('capgo-empty-path-')
    process.env.PATH = emptyBinDir

    const status = await getRepoStarStatus('test-status/no-gh')
    expect(status).toEqual({
      repository: 'test-status/no-gh',
      ghInstalled: false,
      ghLoggedIn: false,
      repositoryExists: false,
      starred: false,
    })
  })

  test('getRepoStarStatus and starRepository report gh unavailable on EACCES (non-executable gh)', async () => {
    const nonExecBinDir = makeTempDir('capgo-nonexec-gh-')
    const ghPath = join(nonExecBinDir, 'gh')
    writeFileSync(ghPath, '#!/bin/sh\nexit 0\n', 'utf8')
    chmodSync(ghPath, 0o644)
    process.env.PATH = nonExecBinDir

    const status = await getRepoStarStatus('test-status/eacces-gh')
    expect(status).toEqual({
      repository: 'test-status/eacces-gh',
      ghInstalled: false,
      ghLoggedIn: false,
      repositoryExists: false,
      starred: false,
    })

    await expect(starRepository('test-status/eacces-gh')).rejects.toThrow(
      'GitHub CLI (`gh`) is not installed. Install it from https://cli.github.com/',
    )
  })

  test('starRepository uses 2 gh calls total for unstarred repo and 1 for already starred', async () => {
    const fake = installFakeGh({ starredRepos: ['test-star-single/already'] })

    const alreadyRes = await starRepository('test-star-single/already')
    expect(alreadyRes).toEqual({ repository: 'test-star-single/already', alreadyStarred: true })
    expect(fake.readLogs().length).toBe(1)

    const newlyStarred = await starRepository('test-star-single/fresh')
    expect(newlyStarred).toEqual({ repository: 'test-star-single/fresh', alreadyStarred: false })
    // 1 prior + 1 repo view + 1 PUT = 3 total
    expect(fake.readLogs().length).toBe(3)
  })
})
