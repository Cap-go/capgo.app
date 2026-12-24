import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TERMINAL_WORKSPACE_ROOT } from '../cloudflare_workers/terminal/lib/constants.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, gitSyncEnv, summarizeGitSync } from '../cloudflare_workers/terminal/lib/git_sync.ts'

const TOKEN = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'
const TEST_SYNC_NONCE = 'c0ffee00c0ffee00c0ffee00c0ffee00'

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

describe.runIf(hasGit && isRoot && hasCapgoUser).sequential('terminal git sync as root with capgo user', () => {
  let root = ''
  beforeAll(() => {
    if (!process.env.CAPGO_PRUNE_NODE) {
      if (existsSync('/exec-daemon/node'))
        process.env.CAPGO_PRUNE_NODE = '/exec-daemon/node'
      else if (existsSync('/usr/bin/node'))
        process.env.CAPGO_PRUNE_NODE = '/usr/bin/node'
    }
    root = mkdtempSync(join(tmpdir(), 'capgo-git-sync-ci-'))
    chmodSync(root, 0o755)
  })
  function bareRemote(name: string) {
    const remote = join(root, `${name}.git`)
    if (spawnSync('test', ['-e', remote]).status !== 0)
      runGit(['init', '-q', '--bare', '-b', 'main', remote])
    return remote
  }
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

  function run(action: 'push' | 'pull', workspace: string, repository: string, branch = 'main', message?: string, scriptOverride?: string) {
    const env = { ...sanitizedGitEnv(), ...gitSyncEnv({ action, repository: 'octo/app', branch, token: TOKEN, message }), CAPGO_GIT_REPOSITORY_URL: repository, CAPGO_GIT_DIR: gitDir(workspace), CAPGO_SYNC_NONCE: TEST_SYNC_NONCE }
    const script = (scriptOverride ?? buildGitSyncScript(action)).replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    const result = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
    return summarizeGitSync(action, result.status ?? -1, `${result.stdout}${result.stderr}`, TOKEN, TEST_SYNC_NONCE)
  }

  function scopeKey(repository: string, branch: string) {
    return createHash('sha256').update(`${repository}\n${branch}\n`).digest('hex')
  }

  function runRepair(workspace: string) {
    const env = { ...sanitizedGitEnv(), CAPGO_GIT_DIR: gitDir(workspace) }
    const script = buildRepairWorkspaceOwnershipScript().replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    return spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
  }

  it('keeps mirror root-owned and scope capgo-owned through push and pull', () => {
    const remote = bareRemote('smoke')
    const capgoUid = spawnSync('id', ['-u', 'capgo']).stdout.toString().trim()
    const ws = workspaceDir('ws-')
    writeFileSync(join(ws, 'a.txt'), 'a')
    const pushed = run('push', ws, remote, 'main', 'first push')
    expect(pushed).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('stat', ['-c', '%u', activeMirrorDir(ws)]).stdout.toString().trim()).toBe('0')
    expect(spawnSync('stat', ['-c', '%u', activeScopeDir(ws)]).stdout.toString().trim()).toBe(capgoUid)
    const ws2 = workspaceDir('ws2-')
    expect(run('pull', ws2, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    expect(readFileSync(join(ws2, 'a.txt'), 'utf8')).toBe('a')
    writeFileSync(join(ws2, 'a.txt'), 'b')
    const pushed2 = run('push', ws2, remote, 'main', 'second push')
    expect(pushed2).toMatchObject({ ok: true, status: 'pushed' })
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('b')
    writeFileSync(join(ws, 'local-only.txt'), 'dirty')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
    expect(readFileSync(join(ws, 'local-only.txt'), 'utf8')).toBe('dirty')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed2.commit })
  })

  it('pull succeeds when commits match but a tracked file was edited locally', () => {
    const remote = bareRemote('edit')
    const ws = workspaceDir('edit-')
    writeFileSync(join(ws, 'a.txt'), 'v1')
    expect(run('push', ws, remote, 'main', 'v1')).toMatchObject({ ok: true, status: 'pushed' })
    writeFileSync(join(ws, 'a.txt'), 'local-edit')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('local-edit')
  })

  it('pulls again immediately after push without requiring a new remote tip', () => {
    const remote = bareRemote('backtoback')
    const ws = workspaceDir('backtoback-')
    writeFileSync(join(ws, 'a.txt'), 'once')
    const pushed = run('push', ws, remote, 'main', 'once')
    expect(pushed).toMatchObject({ ok: true, status: 'pushed' })
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    execFileSync('sleep', ['2'])
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
  })

  it('returns to a cached branch scope and pulls cleanly', () => {
    const branchRemote = bareRemote('cached-ret')
    const seedA = workspaceDir('seed-a-')
    writeFileSync(join(seedA, 'a.txt'), 'a')
    expect(run('push', seedA, branchRemote, 'main', 'a')).toMatchObject({ ok: true, status: 'pushed' })
    const seedB = workspaceDir('seed-b-')
    writeFileSync(join(seedB, 'b.txt'), 'b')
    expect(run('push', seedB, branchRemote, 'other', 'b')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('cached-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const mainKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'b.txt'), 'utf8')).toBe('b')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('a')
    expect(readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()).toBe(mainKey)
  })

  it('switches branches and repairs an interrupted switch with real scope keys', () => {
    const branchRemote = bareRemote('branch-switch')
    const seedMain = workspaceDir('sm-')
    writeFileSync(join(seedMain, 'main.txt'), 'main')
    expect(run('push', seedMain, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedRelease = workspaceDir('sr-')
    writeFileSync(join(seedRelease, 'rel.txt'), 'rel')
    expect(run('push', seedRelease, branchRemote, 'release', 'rel')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('branch-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const mainKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    expect(run('pull', ws, branchRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    const releaseKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    writeFileSync(join(gitDir(ws), '.switch-in-progress'), `${mainKey}\n${releaseKey}\n${branchRemote}\nmain\n`)
    writeFileSync(join(gitDir(ws), '.active-key'), releaseKey)
    const repair = runRepair(ws)
    expect(repair.status, `${repair.stdout}${repair.stderr}`).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(spawnSync('test', ['-e', join(ws, 'rel.txt')]).status).not.toBe(0)
    expect(readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()).toBe(mainKey)
  })

  it('rejects push to branch A after a switch journal names B while active metadata is stale', () => {
    const branchRemote = bareRemote('journal')
    const seedMain = workspaceDir('jm-')
    writeFileSync(join(seedMain, 'only-main.txt'), 'main')
    expect(run('push', seedMain, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedRelease = workspaceDir('jr-')
    writeFileSync(join(seedRelease, 'only-rel.txt'), 'rel')
    expect(run('push', seedRelease, branchRemote, 'release', 'rel')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('journal-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const mainKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    expect(run('pull', ws, branchRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    const releaseKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    writeFileSync(join(gitDir(ws), '.switch-committed'), `${releaseKey}\n${branchRemote}\nrelease\n`)
    writeFileSync(join(gitDir(ws), '.active-key'), mainKey)
    const blocked = run('push', ws, branchRemote, 'main', 'must not land on main')
    expect(blocked.ok).toBe(false)
    const mainTip = runGit(['--git-dir', branchRemote, 'rev-parse', 'main'])
    const files = runGit(['--git-dir', branchRemote, 'ls-tree', '-r', '--name-only', 'main'])
    expect(files).toContain('only-main.txt')
    expect(files).not.toContain('only-rel.txt')
    expect(mainTip).toBeTruthy()
  })

  it('prunes non-ASCII tracked files when switching branches', () => {
    const branchRemote = bareRemote('unicode-switch')
    const nonAscii = join('nested', 'x\u00e9y.txt')
    const seedMain = workspaceDir('u-main-')
    mkdirSync(join(seedMain, 'nested'), { recursive: true })
    writeFileSync(join(seedMain, nonAscii), 'main')
    expect(run('push', seedMain, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedOther = workspaceDir('u-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, branchRemote, 'other', 'other')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('unicode-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(spawnSync('test', ['-e', join(ws, nonAscii)]).status).toBe(0)
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    expect(spawnSync('test', ['-e', join(ws, nonAscii)]).status).not.toBe(0)
    expect(spawnSync('test', ['-e', join(ws, 'other.txt')]).status).toBe(0)
  })

  it('rejects a workspace ref change between commit selection and bundle creation', () => {
    const remote = bareRemote('changed-export')
    const ws = workspaceDir('export-')
    writeFileSync(join(ws, 'file'), 'original')
    expect(run('push', ws, remote).ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'changed')
    // Both commits must already be in the mirror so a missing object cannot mask the mismatch.
    const original = run('push', ws, remote)
    expect(original.ok).toBe(true)
    const raced = buildGitSyncScript('push').replace(
      'if g_ws bundle create',
      'g_ws update-ref HEAD HEAD^ || exit 1; echo MOVED_BEFORE_EXPORT; if g_ws bundle create',
    )
    const result = run('push', ws, remote, 'main', 'changed', raced)
    expect(result.output).toContain('MOVED_BEFORE_EXPORT')
    expect(result.ok).toBe(false)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'main']).trim()).toBe(original.commit)
  })

  it.each(['main', 'feature'])('publishes the exported commit on %s even if both HEADs move before push', (branch) => {
    const remote = bareRemote(`changed-head-${branch}`)
    const ws = workspaceDir('publish-')
    writeFileSync(join(ws, 'file'), 'original')
    const original = run('push', ws, remote)
    expect(original.ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'changed')
    const raced = buildGitSyncScript('push').replaceAll(
      'push_out=$(g_net push',
      'g_ws update-ref HEAD HEAD^ && g_net update-ref --no-deref HEAD "$MIRROR_COMMIT^" || exit 1; echo MOVED_BEFORE_PUSH; push_out=$(g_net push',
    )
    const result = run('push', ws, remote, branch, 'changed', raced)
    expect(result.output).toContain('MOVED_BEFORE_PUSH')
    expect(result.ok).toBe(true)
    expect(runGit(['--git-dir', remote, 'rev-parse', branch]).trim()).toBe(result.commit)
    expect(runGit(['--git-dir', remote, 'rev-parse', `${branch}^`]).trim()).toBe(original.commit)
    expect(runGit(['--git-dir', remote, 'show', `${branch}:file`])).toBe('changed')
  })

  it('seeds from the exported parent even if the previous scope moves after export', () => {
    const remote = bareRemote('changed-seed')
    const ws = workspaceDir('seed-')
    writeFileSync(join(ws, 'file'), 'first')
    expect(run('push', ws, remote).ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'second')
    const parent = run('push', ws, remote)
    expect(parent.ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'feature')
    const raced = buildGitSyncScript('push').replace(
      '\n  GIT_DIR="$SAVED_GIT_DIR"',
      '\n  g_ws update-ref HEAD HEAD^ || exit 1; echo MOVED_AFTER_EXPORT\n  GIT_DIR="$SAVED_GIT_DIR"',
    )
    const result = run('push', ws, remote, 'feature', 'feature', raced)
    expect(result.output).toContain('MOVED_AFTER_EXPORT')
    expect(result.ok).toBe(true)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'feature^']).trim()).toBe(parent.commit)
  })

  it('requires a pull with hidden scope HEAD and packed mirror refs or a legacy scope', () => {
    const repoA = bareRemote('cached-a')
    const repoB = bareRemote('cached-b')
    const ws = workspaceDir('cached-')
    writeFileSync(join(ws, 'file'), 'A')
    const original = run('push', ws, repoA)
    expect(original.ok).toBe(true)
    const scope = activeScopeDir(ws)
    const mirror = activeMirrorDir(ws)
    runGit(['--git-dir', mirror, 'pack-refs', '--all', '--prune'])
    expect(existsSync(join(mirror, 'refs/heads/main'))).toBe(false)
    expect(run('pull', ws, repoB)).toMatchObject({ status: 'remote_empty' })
    writeFileSync(join(ws, 'file'), 'B')
    expect(run('push', ws, repoB).ok).toBe(true)
    const expectBlocked = () => {
      const result = run('push', ws, repoA)
      expect(result.ok).toBe(false)
      expect(result.output).toContain('cached repository')
    }
    rmSync(join(scope, 'HEAD'))
    expectBlocked()
    // Exercise each independent source of cache evidence, including a pre-mirror scope.
    const savedScope = join(root, 'saved-scope')
    renameSync(scope, savedScope)
    expectBlocked()
    renameSync(savedScope, scope)
    rmSync(mirror, { recursive: true })
    expectBlocked()
    expect(runGit(['--git-dir', repoA, 'rev-parse', 'main']).trim()).toBe(original.commit)
  })

  it('does not delete the previous scope when seeding a new branch fails mid-bundle', () => {
    const branchRemote = bareRemote('bundle-fail')
    const probeRemote = bareRemote('bundle-fail-probe')
    const devKey = scopeKey(branchRemote, 'dev')
    const probeDevKey = scopeKey(probeRemote, 'dev')
    const probe = workspaceDir('bundle-ok-')
    writeFileSync(join(probe, 'seed.txt'), 'seed')
    expect(run('push', probe, probeRemote, 'dev', 'seed dev')).toMatchObject({ ok: true, status: 'pushed' })
    expect(existsSync(join(gitDir(probe), 'scopes', probeDevKey))).toBe(true)
    const ws = workspaceDir('bundle-fail-ws-')
    writeFileSync(join(ws, 'keep-main.txt'), 'keep')
    expect(run('push', ws, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const mainKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    const mainScope = join(gitDir(ws), 'scopes', mainKey)
    expect(existsSync(mainScope)).toBe(true)
    writeFileSync(join(ws, 'only-local.txt'), 'local-only')
    const broken = buildGitSyncScript('push').replace(
      'if g_ws bundle create - "$ref_1" 2>/dev/null > "$tmp"; then',
      'echo CAPGO_TEST_BUNDLE_CREATE_FAIL; if false; then',
    )
    const failed = run('push', ws, branchRemote, 'dev', 'new branch', broken)
    expect(failed.ok).toBe(false)
    expect(failed.output).not.toMatch(/Pull .* first|currently on branch/i)
    expect(failed.output).toContain('CAPGO_TEST_BUNDLE_CREATE_FAIL')
    expect(spawnSync('test', ['-e', join(mainScope, 'HEAD')]).status).toBe(0)
    expect(existsSync(join(gitDir(ws), 'scopes', devKey))).toBe(false)
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
  })

  it('updates a cached branch after the remote branch moved', () => {
    const branchRemote = bareRemote('cached-moved')
    const seedA = workspaceDir('mv-a-')
    writeFileSync(join(seedA, 'a.txt'), 'v1')
    expect(run('push', seedA, branchRemote, 'main', 'v1')).toMatchObject({ ok: true, status: 'pushed' })
    const seedB = workspaceDir('mv-b-')
    writeFileSync(join(seedB, 'b.txt'), 'b')
    expect(run('push', seedB, branchRemote, 'other', 'b')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('cached-moved-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(seedA, 'a.txt'), 'v2')
    const v2 = run('push', seedA, branchRemote, 'main', 'v2')
    expect(v2).toMatchObject({ ok: true, status: 'pushed' })
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled', commit: v2.commit })
    expect(readFileSync(join(ws, 'a.txt'), 'utf8')).toBe('v2')
  })

  it('clears a stale index.lock and pending merge on the target scope before switching', () => {
    const branchRemote = bareRemote('target-lock')
    const seedMain = workspaceDir('tl-main-')
    writeFileSync(join(seedMain, 'main.txt'), 'main')
    expect(run('push', seedMain, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedOther = workspaceDir('tl-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, branchRemote, 'other', 'other')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('target-lock-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    const otherKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    const otherScope = join(gitDir(ws), 'scopes', otherKey)
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(otherScope, 'index.lock'), 'stale')
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    expect(spawnSync('test', ['-e', join(otherScope, 'index.lock')]).status).not.toBe(0)
  })

  it('repairs a 0700 git metadata parent to 0711 on sync', () => {
    const remote = bareRemote('parent-mode')
    const ws = workspaceDir('parent-mode-ws-')
    const base = gitDir(ws)
    const parent = join(base, '..')
    chmodSync(parent, 0o700)
    writeFileSync(join(ws, 'x.txt'), 'x')
    expect(run('push', ws, remote, 'main', 'x')).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('stat', ['-c', '%a', parent]).stdout.toString().trim()).toBe('711')
  })

  it('pushes uncommitted work to a new branch without resetting the workspace', () => {
    const remote = bareRemote('new-branch-dirty')
    const ws = workspaceDir('new-branch-dirty-ws-')
    writeFileSync(join(ws, 'keep.txt'), 'v1')
    writeFileSync(join(ws, 'drop.txt'), 'gone')
    expect(run('push', ws, remote, 'main', 'base')).toMatchObject({ ok: true, status: 'pushed' })
    writeFileSync(join(ws, 'keep.txt'), 'edited')
    rmSync(join(ws, 'drop.txt'))
    writeFileSync(join(ws, 'fresh.txt'), 'new')
    const pushed = run('push', ws, remote, 'feature-new', 'feature work')
    expect(pushed).toMatchObject({ ok: true, status: 'pushed' })
    const remoteFiles = runGit(['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'feature-new'])
    expect(remoteFiles).toContain('keep.txt')
    expect(remoteFiles).toContain('fresh.txt')
    expect(remoteFiles).not.toContain('drop.txt')
    expect(readFileSync(join(ws, 'keep.txt'), 'utf8')).toBe('edited')
    expect(spawnSync('test', ['-e', join(ws, 'drop.txt')]).status).not.toBe(0)
    expect(readFileSync(join(ws, 'fresh.txt'), 'utf8')).toBe('new')
  })

  it('recovers a killed merge with index.lock via repair then sync', () => {
    const branchRemote = bareRemote('merge-kill')
    const seedMain = workspaceDir('mk-main-')
    writeFileSync(join(seedMain, 'main.txt'), 'main')
    expect(run('push', seedMain, branchRemote, 'main', 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedOther = workspaceDir('mk-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, branchRemote, 'other', 'other')).toMatchObject({ ok: true, status: 'pushed' })
    const ws = workspaceDir('merge-kill-ws-')
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const mainKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    const otherKey = readFileSync(join(gitDir(ws), '.active-key'), 'utf8').trim()
    expect(run('pull', ws, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const otherScope = join(gitDir(ws), 'scopes', otherKey)
    expect(existsSync(otherScope)).toBe(true)
    writeFileSync(join(otherScope, 'index.lock'), 'stale')
    writeFileSync(join(otherScope, 'MERGE_HEAD'), runGit(['--git-dir', otherScope, 'rev-parse', 'HEAD']))
    writeFileSync(join(gitDir(ws), '.switch-in-progress'), `${mainKey}\n${otherKey}\n${branchRemote}\nmain\n`)
    writeFileSync(join(gitDir(ws), '.active-key'), otherKey)
    expect(runRepair(ws).status).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(spawnSync('test', ['-e', join(ws, 'other.txt')]).status).not.toBe(0)
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
  })
})
