import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, chownSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TERMINAL_WORKSPACE_ROOT } from '../cloudflare_workers/terminal/lib/constants.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, gitSyncEnv, summarizeGitSync } from '../cloudflare_workers/terminal/lib/git_sync.ts'

const TOKEN = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'

function sanitizedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_'))
      env[key] = value
  }
  return env
}

function runGit(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', env: sanitizedGitEnv() })
}

const hasGit = spawnSync('git', ['--version']).status === 0
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
const hasCapgoUser = spawnSync('id', ['-u', 'capgo']).status === 0

describe.runIf(hasGit && isRoot && hasCapgoUser)('terminal git sync as root with capgo user', () => {
  let root = ''
  let remote = ''
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'capgo-git-sync-ci-'))
    chmodSync(root, 0o755)
    remote = join(root, 'remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', remote])
  })
  afterAll(() => {
    if (root)
      rmSync(root, { recursive: true, force: true })
  })

  const capgoIds = () => ({
    uid: Number(spawnSync('id', ['-u', 'capgo']).stdout.toString().trim()),
    gid: Number(spawnSync('id', ['-g', 'capgo']).stdout.toString().trim()),
  })

  /** Match production: capgo-owned workspace (mkdtemp is root-owned 0700). */
  function workspaceDir(prefix: string) {
    const ws = mkdtempSync(join(root, prefix))
    const { uid, gid } = capgoIds()
    chmodSync(ws, 0o755)
    chownSync(ws, uid, gid)
    return ws
  }

  const gitDir = (workspace: string) => `${workspace}.gitdir`
  const activeScopeDir = (workspace: string) => join(gitDir(workspace), 'scopes', readFileSync(join(gitDir(workspace), '.active-key'), 'utf8').trim())
  const activeMirrorDir = (workspace: string) => join(gitDir(workspace), 'mirrors', readFileSync(join(gitDir(workspace), '.active-key'), 'utf8').trim())

  function run(action: 'push' | 'pull', workspace: string, message?: string, repository = remote, branch = 'main') {
    const env = { ...sanitizedGitEnv(), ...gitSyncEnv({ action, repository: 'octo/app', branch, token: TOKEN, message }), CAPGO_GIT_REPOSITORY_URL: repository, CAPGO_GIT_DIR: gitDir(workspace) }
    const script = buildGitSyncScript(action).replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    const result = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
    return summarizeGitSync(action, result.status ?? -1, `${result.stdout}${result.stderr}`, TOKEN)
  }

  function runRepair(workspace: string) {
    const env = { ...sanitizedGitEnv(), CAPGO_GIT_DIR: gitDir(workspace) }
    const script = buildRepairWorkspaceOwnershipScript().replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    return spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
  }

  it('keeps mirror root-owned and scope capgo-owned through push and pull', () => {
    const capgoUid = spawnSync('id', ['-u', 'capgo']).stdout.toString().trim()
    const ws = workspaceDir('ws-')
    writeFileSync(join(ws, 'a.txt'), 'a')
    const pushed = run('push', ws, 'first push')
    expect(pushed).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('stat', ['-c', '%u', activeMirrorDir(ws)]).stdout.toString().trim()).toBe('0')
    expect(spawnSync('stat', ['-c', '%u', activeScopeDir(ws)]).stdout.toString().trim()).toBe(capgoUid)
    const ws2 = workspaceDir('ws2-')
    expect(run('pull', ws2)).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    expect(readFileSync(join(ws2, 'a.txt'), 'utf8')).toBe('a')
    writeFileSync(join(ws2, 'a.txt'), 'b')
    const pushed2 = run('push', ws2, 'second push')
    expect(pushed2).toMatchObject({ ok: true, status: 'pushed' })
    expect(run('pull', ws)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('b')
    writeFileSync(join(ws, 'local-only.txt'), 'dirty')
    expect(run('pull', ws)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
    expect(readFileSync(join(ws, 'local-only.txt'), 'utf8')).toBe('dirty')
    expect(run('pull', ws)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
  })

  it('switches branches and repairs an interrupted switch', () => {
    const branchRemote = join(root, 'branch.git')
    runGit(['init', '-q', '--bare', '-b', 'main', branchRemote])
    const seedMain = workspaceDir('sm-')
    writeFileSync(join(seedMain, 'main.txt'), 'main')
    expect(run('push', seedMain, 'main', branchRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedRelease = workspaceDir('sr-')
    writeFileSync(join(seedRelease, 'rel.txt'), 'rel')
    expect(run('push', seedRelease, 'rel', branchRemote, 'release')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('branch-ws-')
    expect(run('pull', ws, undefined, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('pull', ws, undefined, branchRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'rel.txt'), 'utf8')).toBe('rel')
    const key = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    rmSync(join(ws, 'rel.txt'))
    writeFileSync(join(gitDir(ws), '.switch-in-progress'), `${key}\nnonexistent\n${branchRemote}\nrelease\n`)
    expect(runRepair(ws).status).toBe(0)
    expect(readFileSync(join(ws, 'rel.txt'), 'utf8')).toBe('rel')
    expect(readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()).toBe(key)
  })
})