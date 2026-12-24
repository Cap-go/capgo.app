import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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

  it('preserves a staged deletion of the last file on an unchanged pull', () => {
    const remote = bareRemote('staged-delete')
    const ws = workspaceDir('staged-delete-')
    writeFileSync(join(ws, 'only.txt'), 'tracked')
    const pushed = run('push', ws, remote)
    expect(pushed.ok).toBe(true)
    const scope = activeScopeDir(ws)
    scopeGit(scope, ws, 'rm', 'only.txt')

    expect(run('pull', ws, remote)).toMatchObject({ ok: true, commit: pushed.commit })
    expect(existsSync(join(ws, 'only.txt'))).toBe(false)
    expect(scopeGit(scope, ws, 'diff', '--cached', '--name-status')).toBe('D\tonly.txt')
  })

  it('restores a missing index on an unchanged pull', () => {
    const remote = bareRemote('missing-index')
    const ws = workspaceDir('missing-index-')
    writeFileSync(join(ws, 'only.txt'), 'tracked')
    const pushed = run('push', ws, remote)
    expect(pushed.ok).toBe(true)
    const scope = activeScopeDir(ws)
    rmSync(join(scope, 'index'))
    rmSync(join(ws, 'only.txt'))

    expect(run('pull', ws, remote)).toMatchObject({ ok: true, commit: pushed.commit })
    expect(readFileSync(join(ws, 'only.txt'), 'utf8')).toBe('tracked')
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  })

  it('rebuilds a missing index with clean, modified and absent tracked files', () => {
    const remote = bareRemote('missing-mixed')
    const ws = workspaceDir('missing-mixed-')
    for (const file of ['clean', 'edited', 'missing'])
      writeFileSync(join(ws, file), 'tracked')
    expect(run('push', ws, remote).ok).toBe(true)
    const scope = activeScopeDir(ws)
    rmSync(join(scope, 'index'))
    rmSync(join(ws, 'missing'))
    writeFileSync(join(ws, 'edited'), 'local')

    expect(run('pull', ws, remote).ok).toBe(true)
    expect(readFileSync(join(ws, 'edited'), 'utf8')).toBe('local')
    expect(readFileSync(join(ws, 'missing'), 'utf8')).toBe('tracked')
    expect(scopeGit(scope, ws, 'diff', '--name-only')).toBe('edited')
    expect(scopeGit(scope, ws, 'diff', '--cached', '--name-only')).toBe('')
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

  it.each(['detached', 'switched'])('publishes the new commit from a %s HEAD and reattaches the branch', (mode) => {
    const remote = bareRemote(`head-${mode}`)
    const ws = workspaceDir('head-')
    writeFileSync(join(ws, 'file'), 'original')
    const original = run('push', ws, remote)
    expect(original.ok).toBe(true)
    const scope = activeScopeDir(ws)
    if (mode === 'detached') {
      writeFileSync(join(scope, 'HEAD'), `${original.commit}\n`)
    }
    else {
      runGit(['--git-dir', scope, 'update-ref', 'refs/heads/local', original.commit!])
      runGit(['--git-dir', scope, 'symbolic-ref', 'HEAD', 'refs/heads/local'])
    }
    writeFileSync(join(ws, 'file'), 'changed')
    const result = run('push', ws, remote)
    expect(result.ok, result.output).toBe(true)
    expect(result.commit).not.toBe(original.commit)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'main']).trim()).toBe(result.commit)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'main^']).trim()).toBe(original.commit)
    expect(runGit(['--git-dir', remote, 'show', 'main:file'])).toBe('changed')
    expect(readFileSync(join(scope, 'HEAD'), 'utf8').trim()).toBe('ref: refs/heads/main')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, commit: result.commit })
  })

  const scopeGit = (scope: string, ws: string, ...args: string[]) =>
    runGit(['--git-dir', scope, '--work-tree', ws, '-c', 'user.name=Local', '-c', 'user.email=local@example.com', ...args]).trim()

  /** Commits local.txt on a detached HEAD or on another local branch; the saved branch ref does not move. */
  function commitAwayFromBranch(scope: string, ws: string, mode: string) {
    scopeGit(scope, ws, 'checkout', '-q', ...(mode === 'detached' ? ['--detach'] : ['-b', 'local']))
    writeFileSync(join(ws, 'local.txt'), 'local')
    scopeGit(scope, ws, 'add', 'local.txt')
    scopeGit(scope, ws, 'commit', '-q', '-m', 'local work')
    return scopeGit(scope, ws, 'rev-parse', 'HEAD')
  }

  function expectAttachedAndClean(scope: string, ws: string, commit: string | undefined) {
    expect(readFileSync(join(scope, 'HEAD'), 'utf8').trim()).toBe('ref: refs/heads/main')
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(commit)
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  }

  const pullHeadCases = ['detached', 'switched'].flatMap(mode => [false, true].flatMap(switchBranch => [false, true].map(remoteMoved => ({ mode, switchBranch, remoteMoved }))))

  it.each(pullHeadCases)('pull keeps a local commit on a $mode HEAD (switch branch: $switchBranch, remote moved: $remoteMoved)', ({ mode, switchBranch, remoteMoved }) => {
    const remote = bareRemote(`pull-head-${mode}-${switchBranch}-${remoteMoved}`)
    const seed = workspaceDir('pull-head-seed-')
    writeFileSync(join(seed, 'base.txt'), 'v1')
    expect(run('push', seed, remote)).toMatchObject({ ok: true })
    const seedOther = workspaceDir('pull-head-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, remote, 'other')).toMatchObject({ ok: true })
    const ws = workspaceDir('pull-head-')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, mode)
    if (switchBranch) {
      expect(run('pull', ws, remote, 'other')).toMatchObject({ ok: true })
      expect(existsSync(join(ws, 'local.txt'))).toBe(false)
    }
    if (remoteMoved) {
      writeFileSync(join(seed, 'base.txt'), 'v2')
      expect(run('push', seed, remote)).toMatchObject({ ok: true })
    }
    const remoteTip = runGit(['--git-dir', remote, 'rev-parse', 'main']).trim()

    const pulled = run('pull', ws, remote)
    expect(pulled.ok, pulled.output).toBe(true)
    expect(readFileSync(join(ws, 'local.txt'), 'utf8')).toBe('local')
    expect(readFileSync(join(ws, 'base.txt'), 'utf8')).toBe(remoteMoved ? 'v2' : 'v1')
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
    if (!remoteMoved)
      expect(pulled.commit).toBe(local)
    expectAttachedAndClean(scope, ws, pulled.commit)
    // merge-base --is-ancestor throws when the commit is not an ancestor.
    scopeGit(scope, ws, 'merge-base', '--is-ancestor', local, 'HEAD')
    scopeGit(scope, ws, 'merge-base', '--is-ancestor', remoteTip, 'HEAD')

    const pushed = run('push', ws, remote)
    expect(pushed).toMatchObject({ ok: true, commit: pulled.commit })
    runGit(['--git-dir', remote, 'merge-base', '--is-ancestor', local, 'main'])
  })

  it.each([false, true])('pull reports the remote tip when a detached HEAD already equals it (switch branch: %s)', (switchBranch) => {
    const remote = bareRemote(`pull-tip-${switchBranch}`)
    const seed = workspaceDir('pull-tip-seed-')
    writeFileSync(join(seed, 'base.txt'), 'v1')
    expect(run('push', seed, remote)).toMatchObject({ ok: true })
    const seedOther = workspaceDir('pull-tip-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, remote, 'other')).toMatchObject({ ok: true })
    const ws = workspaceDir('pull-tip-')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, 'detached')
    runGit(['--git-dir', scope, 'push', '-q', remote, `${local}:refs/heads/main`])
    if (switchBranch)
      expect(run('pull', ws, remote, 'other')).toMatchObject({ ok: true })

    const pulled = run('pull', ws, remote)
    expect(pulled.ok, pulled.output).toBe(true)
    expect(pulled.commit).toBe(local)
    expect(readFileSync(join(ws, 'local.txt'), 'utf8')).toBe('local')
    expectAttachedAndClean(scope, ws, local)
  })

  it('pull keeps both sides when the saved branch has its own local commit', () => {
    const remote = bareRemote('pull-both')
    const ws = workspaceDir('pull-both-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    const base = run('push', ws, remote)
    expect(base.ok).toBe(true)
    const scope = activeScopeDir(ws)
    writeFileSync(join(ws, 'saved.txt'), 'saved')
    scopeGit(scope, ws, 'add', 'saved.txt')
    scopeGit(scope, ws, 'commit', '-q', '-m', 'saved branch work')
    const saved = scopeGit(scope, ws, 'rev-parse', 'HEAD')
    scopeGit(scope, ws, 'checkout', '-q', '--detach', base.commit!)
    const local = commitAwayFromBranch(scope, ws, 'detached')

    const pulled = run('pull', ws, remote)
    expect(pulled).toMatchObject({ ok: true, commit: local })
    expect(pulled.output).toContain('Both were kept')
    expect(scopeGit(scope, ws, 'rev-parse', 'HEAD')).toBe(local)
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(saved)
    expect(readFileSync(join(ws, 'local.txt'), 'utf8')).toBe('local')
  })

  /** Replaces one exact piece of the sync script so a test can inject a change at that point. */
  function inject(action: 'push' | 'pull', target: string, replacement: string) {
    const script = buildGitSyncScript(action)
    expect(script.split(target)).toHaveLength(2)
    return script.replace(target, () => replacement)
  }

  const updateSavedBranch = '\n  g_ws update-ref "refs/heads/$CAPGO_GIT_BRANCH" "$1" "$attach_old"'
  const switchHead = 'mv -f "$GIT_DIR/HEAD.lock" "$GIT_DIR/HEAD"'

  it.each([
    ['branch update', updateSavedBranch, '\n  false'],
    ['HEAD switch', switchHead, 'false'],
  ])('pull reports a failed %s, restores the previous branch and keeps the local commit', (step, target, replacement) => {
    const remote = bareRemote(`pull-reattach-fail-${step.replace(' ', '-')}`)
    const ws = workspaceDir('pull-reattach-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    expect(run('push', ws, remote)).toMatchObject({ ok: true })
    const seedOther = workspaceDir('pull-reattach-other-')
    writeFileSync(join(seedOther, 'other.txt'), 'other')
    expect(run('push', seedOther, remote, 'other')).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    const saved = scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')
    const local = commitAwayFromBranch(scope, ws, 'detached')
    expect(run('pull', ws, remote, 'other')).toMatchObject({ ok: true })

    const failed = run('pull', ws, remote, 'main', undefined, inject('pull', target, replacement))
    expect(failed.ok).toBe(false)
    expect(failed.output).toContain('Could not reattach')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
    expect(existsSync(join(ws, 'local.txt'))).toBe(false)
    expect(existsSync(join(gitDir(ws), '.switch-in-progress'))).toBe(false)
    expect(readFileSync(join(scope, 'HEAD'), 'utf8').trim()).toBe(local)
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(saved)
    expect(existsSync(join(scope, 'HEAD.lock'))).toBe(false)

    expect(run('pull', ws, remote)).toMatchObject({ ok: true, commit: local })
    expect(readFileSync(join(ws, 'local.txt'), 'utf8')).toBe('local')
    expectAttachedAndClean(scope, ws, local)
  })

  it('reattach keeps a saved branch that advances after the ancestry check', () => {
    const remote = bareRemote('reattach-branch-race')
    const ws = workspaceDir('reattach-branch-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    expect(run('push', ws, remote)).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, 'detached')
    const advanced = scopeGit(scope, ws, 'commit-tree', '-p', 'refs/heads/main', '-m', 'advanced', 'HEAD^{tree}')
    const failed = run('pull', ws, remote, 'main', undefined, inject('pull', updateSavedBranch, `\n  g_ws update-ref refs/heads/main ${advanced}; echo BRANCH_ADVANCED${updateSavedBranch}`))
    expect(failed.output).toContain('BRANCH_ADVANCED')
    expect(failed.output).toContain('Could not reattach')
    expect(failed.ok).toBe(false)
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(advanced)
    expect(readFileSync(join(scope, 'HEAD'), 'utf8').trim()).toBe(local)
    expect(existsSync(join(scope, 'HEAD.lock'))).toBe(false)
  })

  it.each(['detached', 'switched'])('reattach restores a %s HEAD when the saved branch moves before the HEAD switch', (mode) => {
    const remote = bareRemote(`reattach-late-race-${mode}`)
    const ws = workspaceDir('reattach-late-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    expect(run('push', ws, remote)).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, mode)
    const head = readFileSync(join(scope, 'HEAD'), 'utf8')
    const other = scopeGit(scope, ws, 'commit-tree', '-p', 'refs/heads/main', '-m', 'other', 'refs/heads/main^{tree}')
    const attachHead = '\n  if write_locked_head "ref: refs/heads/$CAPGO_GIT_BRANCH"; then'
    const failed = run('pull', ws, remote, 'main', undefined, inject('pull', attachHead, `\n  g_ws update-ref refs/heads/main ${other} ${local} && echo BRANCH_MOVED${attachHead}`))
    expect(failed.output).toContain('BRANCH_MOVED')
    expect(failed.output).toContain('Could not reattach')
    expect(failed.ok).toBe(false)
    expect(failed.commit).toBeUndefined()
    expect(readFileSync(join(scope, 'HEAD'), 'utf8')).toBe(head)
    expect(scopeGit(scope, ws, 'rev-parse', 'HEAD')).toBe(local)
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(other)
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(ws, 'local.txt'), 'utf8')).toBe('local')
    expect(existsSync(join(scope, 'HEAD.lock'))).toBe(false)

    const retried = run('pull', ws, remote)
    expect(retried).toMatchObject({ ok: true, commit: local })
    expect(retried.output).toContain('Both were kept')
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(other)
  })

  it('reattach blocks other Git processes from moving HEAD until it is attached', () => {
    const remote = bareRemote('reattach-head-race')
    const ws = workspaceDir('reattach-head-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    const base = run('push', ws, remote)
    expect(base.ok).toBe(true)
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, 'detached')
    const raced = inject('pull', updateSavedBranch, `\n  if g_ws update-ref --no-deref HEAD ${base.commit}; then echo HEAD_MOVED; else echo HEAD_LOCKED; fi${updateSavedBranch}`)
    const pulled = run('pull', ws, remote, 'main', undefined, raced)
    expect(pulled.output).toContain('HEAD_LOCKED')
    expect(pulled).toMatchObject({ ok: true, commit: local })
    expectAttachedAndClean(scope, ws, local)
    expect(existsSync(join(scope, 'HEAD.lock'))).toBe(false)
  })

  it('reattach leaves a HEAD that moved before the check untouched', () => {
    const remote = bareRemote('reattach-head-moved')
    const ws = workspaceDir('reattach-moved-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    const base = run('push', ws, remote)
    expect(base.ok).toBe(true)
    const scope = activeScopeDir(ws)
    const local = commitAwayFromBranch(scope, ws, 'detached')
    const newer = scopeGit(scope, ws, 'commit-tree', '-p', local, '-m', 'newer', 'HEAD^{tree}')
    const attach = '\nattach_scope_branch "$PULLED_COMMIT"'
    run('pull', ws, remote, 'main', undefined, inject('pull', attach, `\ng_ws update-ref --no-deref HEAD ${newer}${attach}`))
    expect(readFileSync(join(scope, 'HEAD'), 'utf8').trim()).toBe(newer)
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(base.commit)
  })

  it('pull stops when HEAD is unborn and the saved branch has unpushed commits', () => {
    const remote = bareRemote('pull-unborn')
    const ws = workspaceDir('pull-unborn-')
    writeFileSync(join(ws, 'base.txt'), 'v1')
    expect(run('push', ws, remote)).toMatchObject({ ok: true })
    const scope = activeScopeDir(ws)
    writeFileSync(join(ws, 'saved.txt'), 'saved')
    scopeGit(scope, ws, 'add', 'saved.txt')
    scopeGit(scope, ws, 'commit', '-q', '-m', 'saved branch work')
    const saved = scopeGit(scope, ws, 'rev-parse', 'HEAD')
    scopeGit(scope, ws, 'symbolic-ref', 'HEAD', 'refs/heads/empty')
    const blocked = run('pull', ws, remote)
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('branch without commits')
    expect(scopeGit(scope, ws, 'rev-parse', 'refs/heads/main')).toBe(saved)
    scopeGit(scope, ws, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    expect(run('pull', ws, remote)).toMatchObject({ ok: true, commit: saved })
  })

  it('pull does not switch away from a branch whose metadata is unavailable', () => {
    const remote = bareRemote('switch-no-head')
    const seed = workspaceDir('switch-no-head-seed-')
    writeFileSync(join(seed, 'other.txt'), 'other')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const ws = workspaceDir('switch-no-head-')
    writeFileSync(join(ws, 'main.txt'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    writeFileSync(join(ws, 'main.txt'), 'edited')
    rmSync(join(activeScopeDir(ws), 'HEAD'))
    const blocked = run('pull', ws, remote, 'other')
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('Pull main first')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('edited')
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
    expect(run('pull', ws, remote).ok).toBe(true)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('edited')
  })

  it.each(['main', 'feature'])('rejects a HEAD switched after the commit on %s', (branch) => {
    const remote = bareRemote(`head-after-commit-${branch}`)
    const ws = workspaceDir('head-after-')
    writeFileSync(join(ws, 'file'), 'original')
    const original = run('push', ws, remote)
    expect(original.ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'changed')
    const raced = buildGitSyncScript('push').replace(
      '\nscope_to_mirror ||',
      '\ng_ws update-ref refs/heads/local HEAD^ && g_ws symbolic-ref HEAD refs/heads/local || exit 1; echo SWITCHED_AFTER_COMMIT\nscope_to_mirror ||',
    )
    const result = run('push', ws, remote, branch, 'changed', raced)
    expect(result.output).toContain('SWITCHED_AFTER_COMMIT')
    expect(result.output).toContain('HEAD changed')
    expect(result.ok).toBe(false)
    expect(runGit(['--git-dir', remote, 'for-each-ref', '--format=%(refname) %(objectname)']).trim()).toBe(`refs/heads/main ${original.commit}`)
  })

  const movedHeadCases = ['attached', 'detached', 'first push', 'merge'].flatMap(mode => [true, false].map(headReturns => ({ mode, headReturns })))

  it.each(movedHeadCases)('stops when HEAD moves before the capture and publishes on retry ($mode, HEAD returns to the created commit: $headReturns)', ({ mode, headReturns }) => {
    const remote = bareRemote(`head-before-capture-${mode.replace(' ', '-')}-${headReturns}`)
    const ws = workspaceDir('head-before-')
    writeFileSync(join(ws, 'file'), 'original')
    let published = ''
    let moveHead = 'g_ws update-ref --no-deref HEAD HEAD^'
    if (mode === 'first push') {
      moveHead = 'g_ws update-ref HEAD "$(g_ws commit-tree -m moved "HEAD^{tree}")"'
    }
    else {
      published = run('push', ws, remote).commit!
      const scope = activeScopeDir(ws)
      if (mode === 'detached')
        scopeGit(scope, ws, 'checkout', '-q', '--detach')
      if (mode === 'merge')
        writeFileSync(join(scope, 'MERGE_HEAD'), `${scopeGit(scope, ws, 'commit-tree', '-m', 'side', 'HEAD^{tree}')}\n`)
      writeFileSync(join(ws, 'file'), 'changed')
    }
    const message = 'subject [x 0123456789012345678901234567890123456789] end'
    const capture = '\n  PREPARED_COMMIT=$(printf'
    const raced = inject('push', capture, `\n  echo "CREATED=$(g_ws rev-parse HEAD)"; ${moveHead} || exit 1; echo MOVED_BEFORE_CAPTURE${capture}`)
    const result = run('push', ws, remote, 'main', message, raced)
    expect(result.output).toContain('MOVED_BEFORE_CAPTURE')
    expect(result.output).toContain('HEAD changed')
    expect(result.ok).toBe(false)
    expect(runGit(['--git-dir', remote, 'for-each-ref', '--format=%(objectname)']).trim()).toBe(published)
    const created = /^CREATED=([0-9a-f]{40})$/m.exec(result.output)?.[1]
    expect(created).toBeDefined()
    const scope = join(gitDir(ws), 'scopes', scopeKey(remote, 'main'))
    // The commit stays in the scope. A retry publishes the commit that HEAD holds then.
    expect(scopeGit(scope, ws, 'cat-file', '-t', created!)).toBe('commit')
    if (headReturns)
      scopeGit(scope, ws, 'update-ref', '--no-deref', 'HEAD', created!)
    const retried = run('push', ws, remote, 'main', message)
    expect(retried.ok, retried.output).toBe(true)
    if (headReturns)
      expect(retried.commit).toBe(created)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'main']).trim()).toBe(retried.commit)
  })

  const killScriptBefore = (line: string) => inject('push', line, `\nkill -9 $$${line}`)
  const failNetworkPush = () => buildGitSyncScript('push').replaceAll('push_out=$(g_net push', () => 'push_out=$(echo FORCED_PUSH_FAILURE; false')

  it.each(['\ng_ws add -A ||', '\nensure_ws_repo ||'])('resumes a retained branch creation after a failed network push (first stop: %j)', (firstStop) => {
    const remote = bareRemote(`resume-branch-${firstStop.includes('add') ? 'seeded' : 'unborn'}`)
    const ws = workspaceDir('resume-branch-')
    writeFileSync(join(ws, 'file'), 'main')
    const base = run('push', ws, remote)
    expect(base.ok).toBe(true)
    const scope = join(gitDir(ws), 'scopes', scopeKey(remote, 'feature'))
    const marker = join(gitDir(ws), `.scope-pending-${scopeKey(remote, 'feature')}`)
    writeFileSync(join(ws, 'file'), 'feature')
    // The scope has to exist already for the retry to keep it.
    expect(run('push', ws, remote, 'feature', 'first', killScriptBefore(firstStop)).ok).toBe(false)
    mkdirSync(scope, { recursive: true })
    const failed = run('push', ws, remote, 'feature', 'feature work', failNetworkPush())
    expect(failed.output).toContain('FORCED_PUSH_FAILURE')
    const retained = scopeGit(scope, ws, 'rev-parse', 'HEAD')
    expect(readFileSync(marker, 'utf8')).toContain(retained)
    expect(spawnSync('stat', ['-c', '%u', marker]).stdout.toString().trim()).toBe('0')

    writeFileSync(join(ws, 'later'), 'later')
    const resumed = run('push', ws, remote, 'feature', 'later work')
    expect(resumed.ok, resumed.output).toBe(true)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'feature^']).trim()).toBe(retained)
    expect(runGit(['--git-dir', remote, 'rev-parse', 'feature^^']).trim()).toBe(base.commit)
    expect(existsSync(marker)).toBe(false)
  })

  it('does not resume a retained branch creation from another workspace state or a changed scope', () => {
    const remote = bareRemote('resume-refused')
    const ws = workspaceDir('resume-refused-')
    writeFileSync(join(ws, 'file'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    writeFileSync(join(ws, 'file'), 'feature')
    const beforePush = '\nif [ "$CREATED_FROM_PREV" = "1" ]; then\n  push_out'
    expect(run('push', ws, remote, 'feature', 'feature work', killScriptBefore(beforePush)).ok).toBe(false)
    const scope = join(gitDir(ws), 'scopes', scopeKey(remote, 'feature'))
    const retained = scopeGit(scope, ws, 'rev-parse', 'HEAD')

    // Publishing main moves the commit that the creation started from.
    writeFileSync(join(ws, 'file'), 'main v2')
    expect(run('push', ws, remote).ok).toBe(true)
    const stale = run('push', ws, remote, 'feature')
    expect(stale.ok).toBe(false)
    expect(stale.output).toContain('earlier snapshot')
    expect(scopeGit(scope, ws, 'rev-parse', 'HEAD')).toBe(retained)

    scopeGit(scope, ws, 'update-ref', 'HEAD', scopeGit(scope, ws, 'commit-tree', '-p', retained, '-m', 'own', 'HEAD^{tree}'))
    const changed = run('push', ws, remote, 'feature')
    expect(changed.ok).toBe(false)
    expect(changed.output).toContain('local history')
    expect(runGit(['--git-dir', remote, 'for-each-ref', '--format=%(refname)']).trim()).toBe('refs/heads/main')
  })

  it.each([
    ['before the mirror update', '\nscope_to_mirror ||'],
    ['before the network push', '\nif [ "$CREATED_FROM_PREV" = "1" ]; then\n  push_out'],
  ])('resumes a push to another repository stopped %s only with the same files', (_label, stop) => {
    const suffix = stop.includes('scope_to_mirror') ? 'mirror' : 'network'
    const repoA = bareRemote(`snapshot-a-${suffix}`)
    const repoB = bareRemote(`snapshot-b-${suffix}`)
    const ws = workspaceDir('snapshot-')
    writeFileSync(join(ws, 'file'), 'content')
    expect(run('push', ws, repoA).ok).toBe(true)
    expect(run('push', ws, repoB, 'main', 'first', killScriptBefore(stop)).ok).toBe(false)
    const prepared = scopeGit(join(gitDir(ws), 'scopes', scopeKey(repoB, 'main')), ws, 'rev-parse', 'HEAD')

    writeFileSync(join(ws, 'later'), 'edit for A')
    const blocked = run('push', ws, repoB)
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('earlier snapshot')
    expect(runGit(['--git-dir', repoB, 'for-each-ref']).trim()).toBe('')

    rmSync(join(ws, 'later'))
    expect(run('push', ws, repoB)).toMatchObject({ ok: true, commit: prepared })
    expect(runGit(['--git-dir', repoB, 'rev-parse', 'main']).trim()).toBe(prepared)
  })

  it('does not stage new files on a commit made before the retry state was recorded', () => {
    const repoA = bareRemote('unrecorded-a')
    const repoB = bareRemote('unrecorded-b')
    const ws = workspaceDir('unrecorded-')
    writeFileSync(join(ws, 'file'), 'content')
    expect(run('push', ws, repoA).ok).toBe(true)
    expect(run('push', ws, repoB, 'main', 'first', killScriptBefore('\nif [ -f "$SCOPE_PENDING" ]; then write_scope_pending')).ok).toBe(false)
    writeFileSync(join(ws, 'later'), 'edit for A')
    expect(run('push', ws, repoB).output).toContain('cached repository')
    expect(runGit(['--git-dir', repoB, 'for-each-ref']).trim()).toBe('')
  })

  it('retries an unfinished first push but keeps the guard once the mirror has a commit', () => {
    const repoA = bareRemote('unfinished-a')
    const ws = workspaceDir('unfinished-')
    writeFileSync(join(ws, 'file'), 'content')
    expect(run('push', ws, repoA).ok).toBe(true)
    const killBefore = (line: string) => {
      const script = buildGitSyncScript('push')
      expect(script.split(line)).toHaveLength(2)
      return script.replace(line, () => `\nkill -9 $$${line}`)
    }

    const repoB = bareRemote('unfinished-b')
    const scopeB = join(gitDir(ws), 'scopes', scopeKey(repoB, 'main'))
    expect(run('push', ws, repoB, 'main', 'first', killBefore('\ng_ws add -A ||')).ok).toBe(false)
    expect(existsSync(scopeB)).toBe(true)
    expect(run('pull', ws, repoB)).toMatchObject({ status: 'remote_empty' })
    const retried = run('push', ws, repoB)
    expect(retried.ok, retried.output).toBe(true)
    expect(run('pull', ws, repoA).ok).toBe(true)
    // Established now: missing sandbox HEAD and mirror must not reopen the first-push path.
    rmSync(join(scopeB, 'HEAD'))
    rmSync(join(gitDir(ws), 'mirrors', scopeKey(repoB, 'main')), { recursive: true })
    expect(run('push', ws, repoB).output).toContain('cached repository')

    const repoC = bareRemote('unfinished-c')
    expect(run('push', ws, repoC, 'main', 'first', killBefore('\nif [ "$CREATED_FROM_PREV" = "1" ]; then\n  push_out')).ok).toBe(false)
    rmSync(join(gitDir(ws), 'scopes', scopeKey(repoC, 'main'), 'HEAD'))
    expect(run('push', ws, repoC).output).toContain('cached repository')
  })

  it('keeps the switch journal when the previous scope cannot be restored', () => {
    const remote = bareRemote('journal-kept')
    const seed = workspaceDir('journal-seed-')
    writeFileSync(join(seed, 'other.txt'), 'other')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const ws = workspaceDir('journal-kept-')
    writeFileSync(join(ws, 'main.txt'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    const mainScope = activeScopeDir(ws)
    const journal = join(gitDir(ws), '.switch-in-progress')
    const savedHead = join(root, 'journal-saved-head')
    // The previous HEAD disappears after pruning, then the checkout fails.
    const raced = buildGitSyncScript('pull').replace(
      '\n  g_ws checkout -q --no-overwrite-ignore',
      () => `\n  mv "$PREV_DIR/HEAD" '${savedHead}'; echo HEAD_REMOVED; false`,
    )
    const failed = run('pull', ws, remote, 'other', undefined, raced)
    expect(failed.output).toContain('HEAD_REMOVED')
    expect(failed.ok).toBe(false)
    expect(existsSync(join(ws, 'main.txt'))).toBe(false)
    expect(existsSync(journal)).toBe(true)
    expect(runRepair(ws).status).toBe(1)
    expect(run('pull', ws, remote, 'other').ok).toBe(false)
    expect(existsSync(journal)).toBe(true)
    renameSync(savedHead, join(mainScope, 'HEAD'))
    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(existsSync(journal)).toBe(false)
  })

  it.each([5, 4])('restores pruned files after the previous index was replaced (journal lines: %i)', (lines) => {
    const remote = bareRemote(`journal-index-${lines}`)
    const seed = workspaceDir('journal-index-seed-')
    writeFileSync(join(seed, 'other.txt'), 'other')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const ws = workspaceDir('journal-index-')
    writeFileSync(join(ws, 'main.txt'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    const scope = activeScopeDir(ws)
    const tree = scopeGit(scope, ws, 'rev-parse', 'HEAD^{tree}')
    const journal = join(gitDir(ws), '.switch-in-progress')
    const checkout = '\n  g_ws checkout -q --no-overwrite-ignore'
    expect(run('pull', ws, remote, 'other', undefined, inject('pull', checkout, `\n  scope_ws "$PREV_DIR" read-tree --empty; kill -9 $$${checkout}`)).ok).toBe(false)
    expect(existsSync(join(ws, 'main.txt'))).toBe(false)
    expect(scopeGit(scope, ws, 'ls-files')).toBe('')
    const recorded = readFileSync(journal, 'utf8').split('\n')
    expect(recorded[4]).toBe(tree)
    writeFileSync(journal, `${recorded.slice(0, lines).join('\n')}\n`)

    // An unavailable tree stops the recovery and keeps the journal.
    const object = join(scope, 'objects', tree.slice(0, 2), tree.slice(2))
    renameSync(object, join(root, 'saved-tree'))
    expect(runRepair(ws).status).toBe(1)
    expect(existsSync(journal)).toBe(true)
    renameSync(join(root, 'saved-tree'), object)

    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(existsSync(journal)).toBe(false)
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  })

  /** A workspace on main, and the remote branch `other` with other.txt and shared.txt. */
  function switchFixture(name: string) {
    const remote = bareRemote(name)
    const seed = workspaceDir(`${name}-seed-`)
    writeFileSync(join(seed, 'other.txt'), 'other')
    writeFileSync(join(seed, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n9\n')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const ws = workspaceDir(`${name}-`)
    writeFileSync(join(ws, 'main.txt'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    return { remote, seed, ws, journal: join(gitDir(ws), '.switch-in-progress'), target: join(gitDir(ws), 'scopes', scopeKey(remote, 'other')) }
  }

  const afterTargetFiles = '\nPULLED_COMMIT=$(g_ws rev-parse --verify HEAD)'
  const beforeCheck = '\n  if ! prune_nul'

  it('switches to a branch that replaces a directory with a symlink to its new location', () => {
    const { remote, ws, seed, target, journal } = switchFixture('moved-directory')
    mkdirSync(join(ws, 'docs'))
    writeFileSync(join(ws, 'docs/readme'), 'docs')
    expect(run('push', ws, remote).ok).toBe(true)
    mkdirSync(join(seed, 'packages/docs'), { recursive: true })
    writeFileSync(join(seed, 'packages/docs/readme'), 'docs')
    symlinkSync('packages/docs', join(seed, 'docs'))
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    // The second round uses the cached scopes.
    for (let round = 0; round < 2; round++) {
      const pulled = run('pull', ws, remote, 'other')
      expect(pulled.ok, pulled.output).toBe(true)
      expect(activeScopeDir(ws)).toBe(target)
      expect(readlinkSync(join(ws, 'docs'))).toBe('packages/docs')
      expect(scopeGit(target, ws, 'status', '--porcelain')).toBe('')
      const back = run('pull', ws, remote)
      expect(back.ok, back.output).toBe(true)
      expect(readdirSync(ws).sort()).toEqual(['docs', 'main.txt'])
      expect(readdirSync(join(ws, 'docs'))).toEqual(['readme'])
    }
    expect(existsSync(journal)).toBe(false)
  })

  /** The cached branch other has a local commit that conflicts with its remote tip. The workspace is on main. */
  function conflictFixture(name: string) {
    const fixture = switchFixture(name)
    const { remote, ws, seed, target } = fixture
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    writeFileSync(join(ws, 'other.txt'), 'local')
    scopeGit(target, ws, 'commit', '-am', 'local change')
    const local = scopeGit(target, ws, 'rev-parse', 'HEAD')
    expect(run('pull', ws, remote).ok).toBe(true)
    writeFileSync(join(seed, 'other.txt'), 'remote')
    const pushed = run('push', seed, remote, 'other')
    expect(pushed.ok).toBe(true)
    return { ...fixture, local, tip: pushed.commit }
  }
  const beforeMarker = '\n  write_metadata .switch-committed "$SCOPE_KEY"'
  const killedInConflict = () => inject('pull', beforeMarker, `\n  kill -9 $$${beforeMarker}`)

  function expectMergePublished({ remote, ws, target, journal, local, tip }: ReturnType<typeof conflictFixture>) {
    const pushed = run('push', ws, remote, 'other')
    expect(pushed.ok, pushed.output).toBe(true)
    expect(runGit(['--git-dir', remote, 'show', 'other:other.txt'])).toBe('my resolution')
    expect(runGit(['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'other']).trim()).toBe('other.txt\nshared.txt')
    expect(runGit(['--git-dir', remote, 'log', '-1', '--format=%P', 'other']).trim()).toBe(`${local} ${tip}`)
    expect(activeScopeDir(ws)).toBe(target)
    expect(existsSync(join(target, 'MERGE_HEAD'))).toBe(false)
    expect(existsSync(journal)).toBe(false)
    expect(run('pull', ws, remote).ok).toBe(true)
    expect(readdirSync(ws)).toEqual(['main.txt'])
  }

  it.each([['push', 'other'], ['pull', 'other'], ['push', 'main'], ['pull', 'main']] as const)('publishes an edited conflict resolution after the switch dies before the marker (next sync: %s %s)', (action, branch) => {
    const fixture = conflictFixture(`conflict-${action}-${branch}`)
    const { remote, ws, target, journal } = fixture
    expect(run('pull', ws, remote, 'other', undefined, killedInConflict()).ok).toBe(false)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toContain('<<<<<<<')
    writeFileSync(join(ws, 'other.txt'), 'my resolution')

    // Repair has no channel to report the conflict, so it leaves the state for the next sync.
    expect(runRepair(ws).status).toBe(1)
    expect(existsSync(join(target, 'MERGE_HEAD'))).toBe(true)
    expect(existsSync(journal)).toBe(true)

    const resumed = run(action, ws, remote, branch)
    expect(resumed.status, resumed.output).toBe('pending_merge')
    expect(resumed.output).toContain('Conflicted files:\nother.txt')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('my resolution')
    expect(readFileSync(join(gitDir(ws), '.active-url'), 'utf8')).toBe(remote)
    expect(readFileSync(join(gitDir(ws), '.active-branch'), 'utf8')).toBe('other')
    expectMergePublished(fixture)
  })

  it('publishes a conflict resolution once a recreated file of the previous branch is removed', () => {
    const fixture = conflictFixture('conflict-leftover')
    const { remote, ws } = fixture
    const merge = '\n  g_ws merge --no-edit'
    const pulled = run('pull', ws, remote, 'other', undefined, inject('pull', merge, `\n  printf saved > main.txt${merge}`))
    expect(pulled.status, pulled.output).toBe('merge_conflict')
    expect(pulled.output).toContain('  main.txt\n')
    expect(pulled.output).toContain('Conflicted files:\nother.txt')
    writeFileSync(join(ws, 'other.txt'), 'my resolution')

    const blocked = run('push', ws, remote, 'other')
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('  main.txt')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('saved')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('my resolution')

    rmSync(join(ws, 'main.txt'))
    expect(run('push', ws, remote, 'other').status).toBe('pending_merge')
    expectMergePublished(fixture)
  })

  it('keeps an interrupted merge blocked when it is not of the recorded commits', () => {
    const { remote, ws, target, journal, local } = conflictFixture('conflict-foreign')
    expect(run('pull', ws, remote, 'other', undefined, killedInConflict()).ok).toBe(false)
    writeFileSync(join(ws, 'other.txt'), 'my resolution')
    writeFileSync(join(target, 'MERGE_HEAD'), `${local}\n`)
    const blocked = run('push', ws, remote, 'other')
    expect(blocked.status).toBe('failed')
    expect(blocked.output).toContain('An interrupted merge has pending changes.')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('my resolution')
    expect(existsSync(journal)).toBe(true)
  })

  it('recovers the initial prune without the previous index before allowing a push', () => {
    const { remote, ws, journal } = switchFixture('lost-prev-index')
    const scope = activeScopeDir(ws)
    const stop = inject('pull', '\n  rm -f "$GIT_BASE/.capgo-prune-err-$$"', '\n  kill -9 $$')
    expect(run('pull', ws, remote, 'other', undefined, stop).ok).toBe(false)
    expect(readdirSync(ws)).toEqual([])
    expect(readFileSync(journal, 'utf8').split('\n')[1]).toBe('')
    rmSync(join(scope, 'index'))
    expect(runRepair(ws).status).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
    expect(existsSync(journal)).toBe(false)
    expect(run('push', ws, remote).ok).toBe(true)
    expect(runGit(['--git-dir', remote, 'show', 'main:main.txt'])).toBe('main')
  })

  it('repairs a missing index before merging a remote addition', () => {
    const { remote, ws, seed } = switchFixture('lost-pull-index')
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    const scope = activeScopeDir(ws)
    rmSync(join(scope, 'index'))
    rmSync(join(ws, 'other.txt'))
    writeFileSync(join(seed, 'addition'), 'new')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const pulled = run('pull', ws, remote, 'other')
    expect(pulled.ok, pulled.output).toBe(true)
    expect(scopeGit(scope, ws, 'diff', '--cached', '--name-status')).toBe('')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
    expect(readFileSync(join(ws, 'addition'), 'utf8')).toBe('new')
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  })

  it('rejects a pending branch seed after pulling another repository', () => {
    const { remote, ws } = switchFixture('pending-seed')
    const other = bareRemote('other-repository')
    const editor = workspaceDir('other-repo-')
    writeFileSync(join(editor, 'unrelated'), 'private to other')
    expect(run('push', editor, other).ok).toBe(true)
    const stop = killScriptBefore('\ng_ws add -A ||')
    expect(run('push', ws, remote, 'feature', undefined, stop).ok).toBe(false)
    const feature = join(gitDir(ws), 'scopes', scopeKey(remote, 'feature'))
    expect(scopeGit(feature, ws, 'rev-parse', 'HEAD')).toBe(scopeGit(activeScopeDir(ws), ws, 'rev-parse', 'HEAD'))
    expect(run('pull', ws, other).ok).toBe(true)
    expect(run('push', ws, remote, 'feature').output).toContain('another repository')
    expect(runGit(['--git-dir', remote, 'for-each-ref', 'refs/heads/feature'])).toBe('')
    expect(readdirSync(ws)).toEqual(['unrelated'])
  })

  it('keeps an append through a descriptor opened before pruning and written after hashing', () => {
    const { remote, ws } = switchFixture('open-writer')
    const prune = inject('pull', beforeCheck, `\n  exec 8>>main.txt${beforeCheck}`)
    const compared = 'clean=matches(mode,oids)'
    const raced = prune.replace(compared, `${compared};fs.writeSync(8,"-late")`)
    expect(run('pull', ws, remote, 'other', undefined, raced).ok).toBe(false)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main-late')
    expect(readdirSync(ws)).toEqual(['main.txt'])
  })

  it('repairs a cached file before merging its remote replacement by a directory', () => {
    const { remote, ws, seed, journal } = switchFixture('cached-file')
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    expect(run('pull', ws, remote).ok).toBe(true)
    rmSync(join(seed, 'other.txt'))
    mkdirSync(join(seed, 'other.txt'))
    writeFileSync(join(seed, 'other.txt/new'), 'new')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    const merge = '\n  g_ws merge --no-edit'
    expect(run('pull', ws, remote, 'other', undefined, inject('pull', merge, `\n  kill -9 $$${merge}`)).ok).toBe(false)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
    const repaired = runRepair(ws)
    expect(repaired.status, repaired.stdout + repaired.stderr).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(ws)).toEqual(['main.txt'])
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    expect(readFileSync(join(ws, 'other.txt/new'), 'utf8')).toBe('new')
  })

  it('stops a late save to a pruned path from reaching the target branch', () => {
    const { remote, ws, journal } = switchFixture('late-save')
    const scope = activeScopeDir(ws)
    const checkout = '\n  g_ws checkout -q --no-overwrite-ignore'
    const raced = inject('pull', checkout, `\n  printf saved > main.txt${checkout}`)
    expect(run('pull', ws, remote, 'other', undefined, raced).ok).toBe(false)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('saved')
    expect(activeScopeDir(ws)).toBe(scope)
    expect(existsSync(journal)).toBe(false)
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('M main.txt')
    expect(run('push', ws, remote, 'other').ok).toBe(false)
    expect(runGit(['--git-dir', remote, 'ls-tree', '--name-only', 'other'])).not.toContain('main.txt')
  })

  it('restores a pruned skip-worktree file when a later edit stops the switch', () => {
    const { remote, ws, journal } = switchFixture('skip-restore')
    writeFileSync(join(ws, 'z-last'), 'clean')
    expect(run('push', ws, remote).ok).toBe(true)
    const scope = activeScopeDir(ws)
    scopeGit(scope, ws, 'update-index', '--skip-worktree', 'main.txt')
    const raced = inject('pull', beforeCheck, `\n  printf edited > z-last${beforeCheck}`)
    expect(run('pull', ws, remote, 'other', undefined, raced).ok).toBe(false)
    expect(readFileSync(join(ws, 'z-last'), 'utf8')).toBe('edited')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(existsSync(journal)).toBe(false)
    writeFileSync(join(ws, 'z-last'), 'clean')
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
  })

  function convertedFixture(name: string) {
    const fixture = switchFixture(name)
    const { remote, seed } = fixture
    writeFileSync(join(seed, '.gitattributes'), '*.txt text eol=crlf\nz-id ident\n')
    writeFileSync(join(seed, 'other.txt'), 'tracked\n')
    writeFileSync(join(seed, 'z-id'), '$Id$\n')
    expect(run('push', seed, remote, 'other').ok).toBe(true)
    expect(runGit(['--git-dir', remote, 'show', 'other:other.txt'])).toBe('tracked\n')
    return fixture
  }

  it('switches away from clean CRLF and ident checkouts', () => {
    const { remote, ws } = convertedFixture('converted-switch')
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('tracked\r\n')
    expect(readFileSync(join(ws, 'z-id'), 'utf8')).toMatch(/^\$Id: [a-f0-9]{40} \$$/m)
    expect(scopeGit(activeScopeDir(ws), ws, 'status', '--porcelain')).toBe('')
    const switched = run('pull', ws, remote)
    expect(switched.ok, switched.output).toBe(true)
    expect(readdirSync(ws)).toEqual(['main.txt'])
  })

  it('removes CRLF target files after an interruption even with an empty target index', () => {
    const { remote, ws, journal } = convertedFixture('converted-repair')
    const stop = inject('pull', afterTargetFiles, `\ng_ws read-tree --empty; kill -9 $$${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, stop).ok).toBe(false)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('tracked\r\n')
    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(ws)).toEqual(['main.txt'])
  })

  it('applies the scope smudge filter as capgo without the network credentials', () => {
    const { remote, ws } = switchFixture('converted-filter')
    const scope = activeScopeDir(ws)
    writeFileSync(join(ws, '.gitattributes'), 'main.txt filter=case\n')
    expect(run('push', ws, remote).ok).toBe(true)
    scopeGit(scope, ws, 'config', 'filter.case.clean', 'tr A-Z a-z')
    scopeGit(scope, ws, 'config', 'filter.case.smudge', 'test "$(id -un)" = capgo && test -z "$GIT_CONFIG_VALUE_0$CAPGO_GIT_AUTH_HEADER" && tr a-z A-Z')
    scopeGit(scope, ws, 'config', 'filter.case.required', 'true')
    writeFileSync(join(ws, 'main.txt'), 'MAIN')
    const switched = run('pull', ws, remote, 'other')
    expect(switched.ok, switched.output).toBe(true)
    expect(existsSync(join(ws, 'main.txt'))).toBe(false)
  })

  const afterCheck = '\n    shift 4; set -- "$prune_mode" "$@"'

  // LF bytes convert to the recorded blob under eol=crlf, so pruning them loses nothing. Bytes written after the
  // check were never compared by Git, so that attempt stops. Git status then reports the file as modified because
  // its size differs from the index, until a push refreshes the index and finds nothing to commit.
  it.each([
    ['edited\r\n', 'before', beforeCheck, false],
    ['edited\r\n', 'after', afterCheck, false],
    ['tracked\n', 'before', beforeCheck, true],
    ['tracked\n', 'after', afterCheck, false],
  ])('handles a late change of a CRLF checkout to %j %s the clean check', (edit, when, target, switches) => {
    const { remote, ws } = convertedFixture(`converted-late-${edit.trim()}-${when}`)
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('tracked\r\n')
    const result = run('pull', ws, remote, 'main', undefined, inject('pull', target, `\n  printf '%s' '${edit}' > other.txt${target}`))
    expect(result.ok, result.output).toBe(switches)
    if (!switches) {
      expect(result.output).toContain('  other.txt')
      expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe(edit)
      expect(existsSync(join(ws, 'main.txt'))).toBe(false)
      expect(run('pull', ws, remote).output).toContain('uncommitted changes')
      expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe(edit)
      const pushed = run('push', ws, remote, 'other')
      expect(pushed.ok, pushed.output).toBe(true)
      expect(pushed.output.includes('No changes to commit.')).toBe(edit === 'tracked\n')
      const switched = run('pull', ws, remote)
      expect(switched.ok, switched.output).toBe(true)
    }
    expect(readdirSync(ws)).toEqual(['main.txt'])
  })

  it.each([
    ['text=auto with CRLF bytes', '*.txt text=auto\n', 'one\r\ntwo\r\n'],
    ['eol=crlf with LF bytes', '* text eol=crlf\n', 'one\ntwo\n'],
    ['ident without expansion', '*.txt ident\n', '$Id$\n'],
  ])('switches away from a pushed file that Git reports clean: %s', (name, attributes, content) => {
    const { remote, ws } = switchFixture(`clean-${name.split(' ')[0].replace('=', '-')}`)
    mkdirSync(join(ws, 'd\u00E9p'))
    writeFileSync(join(ws, '.gitattributes'), attributes)
    for (const file of ['main.txt', 'index', 'd\u00E9p/x\u00E9.txt'])
      writeFileSync(join(ws, file), content)
    expect(run('push', ws, remote).ok).toBe(true)
    expect(scopeGit(activeScopeDir(ws), ws, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe(content)
    const switched = run('pull', ws, remote, 'other')
    expect(switched.ok, switched.output).toBe(true)
    expect(readdirSync(ws)).toEqual(['other.txt', 'shared.txt'])
  })

  it('switches away from LF files after pulling a commit that only adds an eol=crlf rule', () => {
    const { remote, ws } = switchFixture('clean-rule')
    writeFileSync(join(ws, 'main.txt'), 'one\ntwo\n')
    expect(run('push', ws, remote).ok).toBe(true)
    const editor = workspaceDir('clean-rule-editor-')
    expect(run('pull', editor, remote).ok).toBe(true)
    writeFileSync(join(editor, '.gitattributes'), '*.txt text eol=crlf\n')
    expect(run('push', editor, remote).ok).toBe(true)
    expect(run('pull', ws, remote).ok).toBe(true)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('one\ntwo\n')
    expect(scopeGit(activeScopeDir(ws), ws, 'status', '--porcelain')).toBe('')
    const switched = run('pull', ws, remote, 'other')
    expect(switched.ok, switched.output).toBe(true)
    expect(readdirSync(ws)).toEqual(['other.txt', 'shared.txt'])
  })

  it('restores a clean converted file as clean when a later file stops the switch', () => {
    const { remote, ws } = switchFixture('clean-stopped')
    writeFileSync(join(ws, '.gitattributes'), '*.txt text eol=crlf\n')
    writeFileSync(join(ws, 'main.txt'), 'one\ntwo\n')
    writeFileSync(join(ws, 'z-last'), 'tracked')
    expect(run('push', ws, remote).ok).toBe(true)
    const stopped = run('pull', ws, remote, 'other', undefined, inject('pull', beforeCheck, `\n  printf edited > z-last${beforeCheck}`))
    expect(stopped.ok).toBe(false)
    expect(readFileSync(join(ws, 'z-last'), 'utf8')).toBe('edited')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('one\r\ntwo\r\n')
    expect(scopeGit(activeScopeDir(ws), ws, 'status', '--porcelain')).toBe('M z-last')
  })

  it.each([['tracked\n', true], ['edited\n', false]])('repairs an interrupted switch only if a rewritten CRLF target file is clean (%j)', (content, clean) => {
    const { remote, ws } = convertedFixture(`clean-repair-${clean}`)
    const stop = inject('pull', afterTargetFiles, `\nkill -9 $$${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, stop).ok).toBe(false)
    writeFileSync(join(ws, 'other.txt'), content)
    const repaired = runRepair(ws)
    expect(repaired.status === 0, `${repaired.stdout}${repaired.stderr}`).toBe(clean)
    if (clean)
      expect(readdirSync(ws)).toEqual(['main.txt'])
    else
      expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe(content)
  })

  it('does not use edited attributes to decide whether another file is clean', () => {
    const { remote, ws } = convertedFixture('clean-edited-rules')
    const stop = inject('pull', afterTargetFiles, `\nkill -9 $$${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, stop).ok).toBe(false)
    writeFileSync(join(ws, '.gitattributes'), 'z-id text ident\n')
    writeFileSync(join(ws, 'z-id'), '$Id$\r\n')
    expect(runRepair(ws).status).not.toBe(0)
    expect(readFileSync(join(ws, 'z-id'), 'utf8')).toBe('$Id$\r\n')
  })

  it('refuses a sandbox-writable legacy FETCH_HEAD pointing to an unrelated valid commit', () => {
    const { remote, ws, journal, target } = switchFixture('legacy-untrusted')
    rmSync(join(gitDir(ws), 'mirrors'), { recursive: true })
    scopeGit(target, ws, 'init', '-q', '-b', 'other')
    scopeGit(target, ws, 'fetch', '-q', remote, 'other')
    rmSync(join(ws, 'main.txt'))
    writeFileSync(join(ws, 'mine'), 'keep')
    scopeGit(target, ws, 'add', 'mine')
    const unrelated = scopeGit(target, ws, 'commit-tree', '-m', 'unrelated', scopeGit(target, ws, 'write-tree'))
    writeFileSync(join(target, 'FETCH_HEAD'), `${unrelated}\t\tother\n`)
    const { uid, gid } = capgoIds()
    chownSync(target, uid, gid)
    chownSync(join(target, 'FETCH_HEAD'), uid, gid)
    writeFileSync(join(ws, 'other.txt'), 'other')
    writeFileSync(journal, `${scopeKey(remote, 'main')}\n${scopeKey(remote, 'other')}\n${remote}\nmain\n`)

    expect(runRepair(ws).status).toBe(1)
    expect(run('pull', ws, remote).ok).toBe(false)
    expect(readFileSync(join(ws, 'mine'), 'utf8')).toBe('keep')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
    expect(existsSync(journal)).toBe(true)
  })

  it.each(['assume-unchanged', 'skip-worktree', 'late write'])('keeps edits hidden from status by %s', (mode) => {
    const { remote, ws } = switchFixture(`hidden-${mode.replace(' ', '-')}`)
    const scope = activeScopeDir(ws)
    let script
    if (mode === 'late write') {
      const prune = '\n  if ! prune_nul'
      script = inject('pull', prune, `\n  printf edited > main.txt${prune}`)
    }
    else {
      scopeGit(scope, ws, 'update-index', `--${mode}`, 'main.txt')
      writeFileSync(join(ws, 'main.txt'), 'edited')
      expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
    }

    expect(run('pull', ws, remote, 'other', undefined, script).ok).toBe(false)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('edited')
    expect(activeScopeDir(ws)).toBe(scope)
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
  })

  it.each(['index.lock', 'HEAD.lock'])('respects an existing %s on the active scope', (name) => {
    const { remote, ws } = switchFixture(`busy-${name}`)
    const lock = join(activeScopeDir(ws), name)
    writeFileSync(lock, 'transaction')
    expect(run('pull', ws, remote).ok).toBe(false)
    expect(run('pull', ws, remote, 'other').ok).toBe(false)
    expect(readFileSync(lock, 'utf8')).toBe('transaction')
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    rmSync(lock)
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
  })

  /** Adds an uninitialized submodule to a pushed branch. */
  function pushGitlink(remote: string, ws: string, branch: string, path: string, oid = '1'.repeat(40)) {
    scopeGit(activeScopeDir(ws), ws, 'update-index', '--add', '--cacheinfo', `160000,${oid},${path}`)
    const { uid, gid } = capgoIds()
    spawnSync('sh', ['-c', `mkdir -p "$1" && chown -R ${uid}:${gid} "$1"`, 'sh', join(ws, path)])
    const pushed = run('push', ws, remote, branch)
    expect(pushed.ok, pushed.output).toBe(true)
    expect(runGit(['--git-dir', remote, 'ls-tree', '-r', branch])).toContain(`160000 commit ${oid}\t${path}`)
  }

  it('switches away from and back to a branch with an uninitialized submodule', () => {
    const { remote, ws } = switchFixture('gitlink-switch')
    pushGitlink(remote, ws, 'main', 'libs/sub')
    const scope = activeScopeDir(ws)
    const switched = run('pull', ws, remote, 'other')
    expect(switched.ok, switched.output).toBe(true)
    expect(readdirSync(ws).sort()).toEqual(['other.txt', 'shared.txt'])
    const back = run('pull', ws, remote)
    expect(back.ok, back.output).toBe(true)
    expect(readdirSync(ws).sort()).toEqual(['libs', 'main.txt'])
    expect(readdirSync(join(ws, 'libs/sub'))).toEqual([])
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  })

  it.each(['rollback', 'recovery', 'initial prune'])('restores the previous branch when both branches have submodules (%s)', (mode) => {
    const { remote, seed, ws, journal } = switchFixture(`gitlink-${mode.replace(' ', '-')}`)
    pushGitlink(remote, ws, 'main', 'libs/sub')
    pushGitlink(remote, seed, 'other', 'vendor/dep')
    const scope = activeScopeDir(ws)
    // The target submodule directory gets contents before the cleanup in the rollback and recovery cases.
    const populate = 'printf keep > vendor/dep/own'
    const script = mode === 'initial prune'
      ? inject('pull', '\n  rm -f "$GIT_BASE/.capgo-prune-err-$$"', '\n  kill -9 $$')
      : inject('pull', afterTargetFiles, `\n${populate}; ${mode === 'rollback' ? 'restore_prev; exit 1' : 'kill -9 $$'}${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, script).ok).toBe(false)
    if (mode !== 'rollback') {
      expect(existsSync(join(ws, 'libs'))).toBe(false)
      expect(existsSync(journal)).toBe(true)
      const repaired = runRepair(ws)
      expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    }
    expect(existsSync(journal)).toBe(false)
    expect(activeScopeDir(ws)).toBe(scope)
    expect(readdirSync(join(ws, 'libs/sub'))).toEqual([])
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
    if (mode !== 'initial prune') {
      expect(readFileSync(join(ws, 'vendor/dep/own'), 'utf8')).toBe('keep')
      rmSync(join(ws, 'vendor'), { recursive: true })
    }
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
  })

  it('keeps submodule contents when the target has the same submodule, on first and cached checkouts', () => {
    const { remote, seed, ws } = switchFixture('gitlink-kept')
    pushGitlink(remote, ws, 'main', 'libs/sub')
    pushGitlink(remote, seed, 'other', 'libs/sub')
    writeFileSync(join(ws, 'libs/sub/own'), 'keep')
    for (const branch of ['other', 'main', 'other']) {
      const pulled = run('pull', ws, remote, branch)
      expect(pulled.ok, pulled.output).toBe(true)
      expect(readFileSync(join(ws, 'libs/sub/own'), 'utf8')).toBe('keep')
      expect(scopeGit(activeScopeDir(ws), ws, 'status', '--porcelain')).toBe('')
    }
  })

  it.each(['missing', 'different commit', 'tracked files'])('stops the switch and keeps submodule contents when the target submodule is not the same (%s)', (kind) => {
    const { remote, seed, ws, journal } = switchFixture(`gitlink-stop-${kind.replace(' ', '-')}`)
    pushGitlink(remote, ws, 'main', 'libs/sub')
    if (kind === 'different commit') {
      pushGitlink(remote, seed, 'other', 'libs/sub', '2'.repeat(40))
    }
    else if (kind === 'tracked files') {
      // Identical contents in the target must not make the local file removable.
      mkdirSync(join(seed, 'libs/sub'), { recursive: true })
      writeFileSync(join(seed, 'libs/sub/own'), 'keep')
      expect(run('push', seed, remote, 'other').ok).toBe(true)
    }
    writeFileSync(join(ws, 'libs/sub/own'), 'keep')
    const scope = activeScopeDir(ws)
    const stopped = run('pull', ws, remote, 'other')
    expect(stopped.ok).toBe(false)
    expect(stopped.output).toContain('  libs/sub (submodule directory is not empty)')
    expect(readFileSync(join(ws, 'libs/sub/own'), 'utf8')).toBe('keep')
    expect(readdirSync(ws).sort()).toEqual(['libs', 'main.txt'])
    expect(existsSync(journal)).toBe(false)
    expect(activeScopeDir(ws)).toBe(scope)
    expect(scopeGit(scope, ws, 'status', '--porcelain')).toBe('')
    rmSync(join(ws, 'libs/sub/own'))
    const switched = run('pull', ws, remote, 'other')
    expect(switched.ok, switched.output).toBe(true)
  })

  it('never prunes if publishing the switch journal fails', () => {
    const { remote, ws, journal } = switchFixture('journal-io')
    mkdirSync(journal)
    expect(run('pull', ws, remote, 'other').ok).toBe(false)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
  })

  it.each(['.switch-committed', '.active-branch'])('keeps recovery evidence when writing %s fails', (name) => {
    const { remote, ws, journal } = switchFixture(`write-${name}`)
    const fault = join(gitDir(ws), name)
    const script = inject('pull', afterTargetFiles, `\nrm -f "${fault}"; mkdir "${fault}"${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, script).ok).toBe(false)
    expect(existsSync(journal)).toBe(true)
    if (name === '.active-branch') {
      expect(runRepair(ws).status).toBe(1)
      expect(existsSync(join(gitDir(ws), '.switch-committed'))).toBe(true)
    }
    rmSync(fault, { recursive: true })
    expect(runRepair(ws).status).toBe(0)
    expect(existsSync(journal)).toBe(false)
    const forward = name === '.active-branch'
    expect(readFileSync(join(gitDir(ws), '.active-branch'), 'utf8')).toBe(forward ? 'other' : 'main')
    expect(readdirSync(ws).sort()).toEqual(forward ? ['other.txt', 'shared.txt'] : ['main.txt'])
  })

  it('recovers an edit after interruption between the protected rename and comparison', () => {
    const { remote, ws, journal } = switchFixture('prune-interrupted')
    const rename = 'fs.renameSync(base,held);'
    const script = inject('pull', rename, `fs.writeFileSync(base,"edited");${rename}process.exit(1);`)
    expect(run('pull', ws, remote, 'other', undefined, script).ok).toBe(false)
    expect(existsSync(journal)).toBe(true)
    expect(existsSync(join(ws, 'main.txt'))).toBe(false)
    writeFileSync(join(ws, 'main.txt'), 'new arrival')
    expect(runRepair(ws).status).toBe(1)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('new arrival')
    rmSync(join(ws, 'main.txt'))
    expect(runRepair(ws).status).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('edited')
    expect(existsSync(journal)).toBe(false)
    expect(existsSync(`${ws}.capgo-prune`)).toBe(false)
  })

  it('recovers a four-line switch journal from scope FETCH_HEAD without mirrors', () => {
    const { remote, ws, journal, target } = switchFixture('legacy-switch')
    rmSync(join(gitDir(ws), 'mirrors'), { recursive: true })
    scopeGit(target, ws, 'init', '-q', '-b', 'other')
    scopeGit(target, ws, 'fetch', '-q', '--no-tags', remote, '+refs/heads/other:refs/remotes/origin/other')
    writeFileSync(journal, `${scopeKey(remote, 'main')}\n${scopeKey(remote, 'other')}\n${remote}\nmain\n`)
    rmSync(join(ws, 'main.txt'))
    // The old checkout wrote files but died before updating the unborn target HEAD.
    scopeGit(target, ws, 'read-tree', 'FETCH_HEAD')
    scopeGit(target, ws, 'checkout-index', 'other.txt')
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')

    // A lock delays recovery until after ownership has changed. Only the pinned result remains trusted.
    const tip = scopeGit(target, ws, 'rev-parse', 'FETCH_HEAD')
    writeFileSync(join(target, 'index.lock'), 'busy')
    expect(runRepair(ws).status).toBe(1)
    expect(readFileSync(journal, 'utf8').split('\n')[5]).toBe(tip)
    rmSync(join(target, 'index.lock'))
    rmSync(join(target, 'FETCH_HEAD'))
    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(ws)).toEqual(['main.txt'])
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(run('pull', ws, remote, 'other').ok).toBe(true)
    expect(scopeGit(target, ws, 'status', '--porcelain')).toBe('')
  })

  it.each([['first checkout', 7], ['first checkout', 5], ['merge', 7]] as const)('removes the target files after the target index was replaced (%s, journal lines: %i)', (mode, lines) => {
    const { remote, seed, ws, journal, target } = switchFixture(`target-index-${mode.replace(' ', '-')}-${lines}`)
    if (mode === 'merge') {
      expect(run('pull', ws, remote, 'other').ok).toBe(true)
      writeFileSync(join(ws, 'shared.txt'), 'local\n2\n3\n4\n5\n6\n7\n8\n9\n')
      writeFileSync(join(ws, 'local.txt'), 'local')
      scopeGit(target, ws, 'add', '-A')
      scopeGit(target, ws, 'commit', '-q', '-m', 'local work')
      expect(run('pull', ws, remote).ok).toBe(true)
      writeFileSync(join(seed, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\nremote\n')
      expect(run('push', seed, remote, 'other').ok).toBe(true)
    }
    const stopped = inject('pull', afterTargetFiles, `\ng_ws read-tree --empty; kill -9 $$${afterTargetFiles}`)
    expect(run('pull', ws, remote, 'other', undefined, stopped).ok).toBe(false)
    if (mode === 'merge')
      expect(readFileSync(join(ws, 'shared.txt'), 'utf8')).toBe('local\n2\n3\n4\n5\n6\n7\n8\nremote\n')
    expect(existsSync(join(ws, 'other.txt'))).toBe(true)
    expect(scopeGit(target, ws, 'ls-files')).toBe('')
    writeFileSync(journal, `${readFileSync(journal, 'utf8').split('\n').slice(0, lines).join('\n')}\n`)

    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(ws)).toEqual(['main.txt'])
    expect(run('push', ws, remote).ok).toBe(true)
    expect(runGit(['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main']).trim()).toBe('main.txt')
    const pulled = run('pull', ws, remote, 'other')
    expect(pulled.ok, pulled.output).toBe(true)
    expect(scopeGit(target, ws, 'status', '--porcelain')).toBe('')
    expect(existsSync(join(ws, 'other.txt'))).toBe(true)
  })

  it('keeps the journal and the files when target cleanup cannot be completed', () => {
    const { remote, ws, journal } = switchFixture('target-edited')
    expect(run('pull', ws, remote, 'other', undefined, inject('pull', afterTargetFiles, `\nkill -9 $$${afterTargetFiles}`)).ok).toBe(false)
    writeFileSync(join(ws, 'other.txt'), 'edited')
    writeFileSync(join(ws, 'own.txt'), 'own')
    // Neither the edited file nor an unrelated file becomes removable by staging it in the target index.
    const target = join(gitDir(ws), 'scopes', scopeKey(remote, 'other'))
    scopeGit(target, ws, 'add', '-A')
    const blocked = runRepair(ws)
    expect(blocked.status).toBe(1)
    expect(blocked.stdout).toContain('  other.txt\n')
    expect(run('push', ws, remote).ok).toBe(false)
    expect(existsSync(journal)).toBe(true)
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('edited')
    expect(readFileSync(join(ws, 'own.txt'), 'utf8')).toBe('own')

    rmSync(join(ws, 'other.txt'))
    const repaired = runRepair(ws)
    expect(repaired.status, `${repaired.stdout}${repaired.stderr}`).toBe(0)
    expect(existsSync(journal)).toBe(false)
    expect(readdirSync(ws).sort()).toEqual(['main.txt', 'own.txt'])
  })

  it.each(['new file', 'edit'])('pull stops when a staged %s appears after the clean check', (change) => {
    const { remote, ws, journal } = switchFixture(`staged-late-${change.replace(' ', '-')}`)
    const scope = activeScopeDir(ws)
    const file = change === 'edit' ? 'main.txt' : 'late.txt'
    const capture = '\n  require_unlocked_scope "$PREV_DIR"'
    const raced = inject('pull', capture, `\n  printf late > ${file}; scope_ws "$PREV_DIR" add ${file} && echo STAGED_LATE${capture}`)
    const stopped = run('pull', ws, remote, 'other', undefined, raced)
    expect(stopped.output).toContain('STAGED_LATE')
    expect(stopped.output).toContain('workspace changed while switching')
    expect(stopped.ok).toBe(false)
    expect(existsSync(journal)).toBe(false)
    expect(readFileSync(join(ws, file), 'utf8')).toBe('late')
    expect(existsSync(join(ws, 'main.txt'))).toBe(true)
    expect(existsSync(join(ws, 'other.txt'))).toBe(false)
    expect(activeScopeDir(ws)).toBe(scope)
    expect(scopeGit(scope, ws, 'diff', '--cached', '--name-only')).toBe(file)
  })

  it('never deletes cached state that a failed branch creation did not create', () => {
    const remote = bareRemote('cleanup-owned')
    const ws = workspaceDir('cleanup-owned-')
    writeFileSync(join(ws, 'file'), 'main')
    expect(run('push', ws, remote).ok).toBe(true)
    const breakPush = buildGitSyncScript('push').replaceAll('push_out=$(g_net push', () => 'push_out=$(echo FORCED_PUSH_FAILURE; false')

    // An established target stays cached even if its HEAD is missing and the remote branch is gone.
    expect(run('push', ws, remote, 'feature').ok).toBe(true)
    const scope = activeScopeDir(ws)
    const mirror = activeMirrorDir(ws)
    expect(run('pull', ws, remote).ok).toBe(true)
    runGit(['--git-dir', remote, 'branch', '-D', 'feature'])
    rmSync(join(scope, 'HEAD'))
    const blocked = run('push', ws, remote, 'feature', 'retry', breakPush)
    expect(blocked.ok).toBe(false)
    expect(blocked.output).toContain('local history')
    expect(existsSync(join(scope, 'objects'))).toBe(true)
    expect(runGit(['--git-dir', mirror, 'rev-parse', '--verify', 'refs/heads/feature']).trim()).toMatch(/^[0-9a-f]{40}$/)

    // A mirror left by a pull probe survives a failed creation without the attempted ref, so a retry works.
    expect(run('pull', ws, remote, 'fresh')).toMatchObject({ status: 'branch_missing' })
    const freshMirror = join(gitDir(ws), 'mirrors', scopeKey(remote, 'fresh'))
    const failed = run('push', ws, remote, 'fresh', 'fresh', breakPush)
    expect(failed.output).toContain('FORCED_PUSH_FAILURE')
    expect(failed.ok).toBe(false)
    expect(existsSync(join(gitDir(ws), 'scopes', scopeKey(remote, 'fresh')))).toBe(false)
    expect(existsSync(freshMirror)).toBe(true)
    expect(runGit(['--git-dir', freshMirror, 'for-each-ref']).trim()).toBe('')
    const retried = run('push', ws, remote, 'fresh')
    expect(retried.ok, retried.output).toBe(true)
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

  it('waits for the target index lock to be released before switching', () => {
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
    writeFileSync(join(otherScope, 'index.lock'), 'transaction')
    expect(run('pull', ws, branchRemote, 'other').ok).toBe(false)
    expect(readFileSync(join(otherScope, 'index.lock'), 'utf8')).toBe('transaction')
    rmSync(join(otherScope, 'index.lock'))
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
    expect(runRepair(ws).status).toBe(1)
    expect(readFileSync(join(otherScope, 'index.lock'), 'utf8')).toBe('stale')
    expect(existsSync(join(gitDir(ws), '.switch-in-progress'))).toBe(true)
    rmSync(join(otherScope, 'index.lock'))
    expect(runRepair(ws).status).toBe(0)
    expect(readFileSync(join(ws, 'main.txt'), 'utf8')).toBe('main')
    expect(spawnSync('test', ['-e', join(ws, 'other.txt')]).status).not.toBe(0)
    expect(run('pull', ws, branchRemote, 'other')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'other.txt'), 'utf8')).toBe('other')
  })
})
