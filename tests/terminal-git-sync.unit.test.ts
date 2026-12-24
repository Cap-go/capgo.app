import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TERMINAL_WORKSPACE_ROOT } from '../cloudflare_workers/terminal/lib/constants.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, gitSyncEnv, parseGitSyncRequest, scrubGitOutput, summarizeGitSync } from '../cloudflare_workers/terminal/lib/git_sync.ts'

const TOKEN = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'
const TEST_SYNC_NONCE = 'c0ffee00c0ffee00c0ffee00c0ffee00'

describe('terminal git sync request', () => {
  it('accepts a push request and rejects shell-shaped fields', () => {
    const ok = parseGitSyncRequest({ action: 'push', repository: 'octo/app', branch: 'feature/login', token: TOKEN, message: 'Add login' })
    expect(ok.ok).toBe(true)
    for (const bad of [
      { action: 'rm', repository: 'octo/app', branch: 'main', token: TOKEN },
      { action: 'push', repository: 'octo/app;id', branch: 'main', token: TOKEN },
      { action: 'push', repository: 'octo/../x', branch: 'main', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: '-c core.x', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: 'a..b', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: 'release.', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: '/main', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: 'feature//login', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: 'feature.lock/login', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: '.hidden', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: '@', token: TOKEN },
      { action: 'push', repository: 'octo/app', branch: 'main', token: 'short' },
      { action: 'push', repository: 'octo/app', branch: 'main', token: `${TOKEN}$(id)` },
    ]) {
      expect(parseGitSyncRequest(bad).ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('keeps the token out of the script and only in git config environment', () => {
    const request = { action: 'push' as const, repository: 'octo/app', branch: 'main', token: TOKEN }
    for (const action of ['push', 'pull'] as const) {
      const script = buildGitSyncScript(action)
      expect(script).not.toContain(TOKEN)
      expect(script).toContain('core.hooksPath=/dev/null')
      expect(script).toContain('GIT_BASE="${CAPGO_GIT_DIR:-/var/lib/capgo-git/repo}"')
      expect(script).toContain('chown -R -h -P capgo:capgo .')
      expect(script).toContain('g_net()')
      expect(script).toContain('g_ws()')
      expect(script).toContain('store_git_auth')
      expect(script).toContain('assert_mirror_clean()')
      expect(script).toContain('GIT_BASE/mirrors')
      expect(script).toContain('scope_to_mirror()')
      expect(script).toContain('mirror_to_scope()')
      expect(script).toContain('ensure_git_base_layout()')
      expect(script).toContain('chmod 711 "$parent"')
      expect(script).toContain('mktemp -p "$GIT_BASE" .capgo-bundle.XXXXXX')
      expect(script).toContain('scope_ws()')
      expect(script).toContain('repair_active_scopes_ownership()')
      expect(script).toContain('bundle_ws_to_capgo()')
      expect(script).toContain('bundle_net_to_capgo()')
      expect(script).toContain('write_bundle_file()')
      expect(script).toContain('capgo_sync_line()')
      expect(script).toContain('CAPGO_SYNC_NONCE')
      expect(script).toContain('acquire_git_base_lock()')
      expect(script).toContain('flock -w "$lock_wait"')
      expect(script).toContain('chmod 600 "${GIT_BASE}.lock"')
      expect(script).toContain('rm -f "$GIT_BASE"/.capgo-bundle*')
      expect(script).toContain('gc.autoDetach=false')
      expect(script).toContain('maintenance.autoDetach=false')
      expect(script).not.toContain('setsid git')
      if (action === 'push') {
        expect(script).toContain('update-ref "refs/heads/$CAPGO_GIT_BRANCH"')
        expect(script).toContain('read-tree "$bundle_tip"')
        expect(script).not.toContain('reset --hard "$seed_tip"')
      }
      if (action === 'pull')
        expect(script).toContain('restore_missing "$GIT_DIR"')
      if (action === 'push') {
        expect(script).toContain('g_net bundle list-heads')
        expect(script).toContain('MIRROR_COMMIT="$bundle_tip"')
        expect(script).toContain('Prepared commit does not match mirror tip')
      }
      expect(script).toContain(`runuser -u capgo -g capgo`)
      expect(script).toContain('unset GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0')
      expect(script).toContain('env -i PATH="$PATH" runuser')
      expect(script).toContain('GIT_CONFIG_GLOBAL=/dev/null')
      expect(script).not.toMatch(/\bg add\b/)
      expect(script).not.toContain('prep_ws_git')
      expect(script).toContain('g_net ls-remote')
      if (action === 'pull')
        expect(script).toContain('g_net fetch')
      else
        expect(script).toContain('g_net bundle')
      if (action === 'push') {
        expect(script).toContain('g_net push')
        expect(script).toContain('g_ws add -A')
        expect(script).toContain('g_ws -c core.abbrev=40 commit')
      }
      else {
        expect(script).toContain('g_ws merge')
      }
    }
    expect(buildRepairWorkspaceOwnershipScript()).toContain('[ ! -L /workspace/project ]')
    expect(buildRepairWorkspaceOwnershipScript()).toContain('chown -R -h -P capgo:capgo /workspace/project')
    expect(buildRepairWorkspaceOwnershipScript()).toContain('repair_all_scopes_ownership')
    expect(buildRepairWorkspaceOwnershipScript()).toContain('prepare_scope_gitdir "$GIT_BASE/scopes/$switch_target"')
    const env = gitSyncEnv(request)
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader')
    expect(env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${btoa(`x-access-token:${TOKEN}`)}`)
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null')
    expect(env.GIT_CONFIG_COUNT).toBe('1')
    expect(env.CAPGO_GIT_REPOSITORY_URL).toBe('https://github.com/octo/app.git')
  })

  it('checks mirror ownership when only BSD stat syntax is available', () => {
    const script = buildGitSyncScript('pull')
    const helpers = script.slice(script.indexOf('ensure_git_base_layout() {'), script.indexOf('g_net() {'))
    const check = spawnSync('sh', ['-c', [
      'stat() { [ "$1" = -f ] && [ "$2" = "%u" ] && id -u; }',
      'GIT_MIRROR=.',
      helpers,
      'assert_mirror_clean',
    ].join('\n')])
    expect(check.status).toBe(0)
  })

  it('ignores commit and status markers from another sync or without a nonce', () => {
    const forged = ['CAPGO_GIT_SYNC:wrong:COMMIT=deadbeef', 'CAPGO_GIT_SYNC:wrong:REMOTE_EMPTY', 'CAPGO_GIT_SYNC::PUSH_REJECTED', 'CAPGO_GIT_PENDING_MERGE'].join('\n')
    expect(summarizeGitSync('pull', 0, forged, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('push', 1, forged, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
    const verified = `CAPGO_GIT_SYNC:${TEST_SYNC_NONCE}:COMMIT=cafebabe`
    expect(summarizeGitSync('push', 0, `${forged}\n${verified}`, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: true, status: 'pushed', commit: 'cafebabe' })
  })

  it('scrubs the token and maps statuses', () => {
    const leaked = `remote: ${TOKEN}\nAuthorization: basic ${btoa(`x-access-token:${TOKEN}`)}`
    expect(scrubGitOutput(leaked, TOKEN)).not.toContain(TOKEN)
    expect(scrubGitOutput(leaked, TOKEN)).not.toContain(btoa(`x-access-token:${TOKEN}`))
    const m = (kind: string) => `CAPGO_GIT_SYNC:${TEST_SYNC_NONCE}:${kind}`
    expect(summarizeGitSync('push', 0, `${m('COMMIT=abc1234')}\n`, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: true, status: 'pushed', commit: 'abc1234' })
    expect(summarizeGitSync('push', 0, 'CAPGO_GIT_COMMIT=deadbeef\n', TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('push', 0, `${m('COMMIT=deadbeef')}\nCAPGO_GIT_COMMIT=cafebabe\n`, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: true, commit: 'deadbeef' })
    expect(summarizeGitSync('push', 1, `rejected\n${m('PUSH_REJECTED')}`, TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'push_rejected', output: 'rejected' })
    expect(summarizeGitSync('pull', 0, m('REMOTE_EMPTY'), TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: true, status: 'remote_empty' })
    expect(summarizeGitSync('pull', 128, 'fatal: repository \'https://github.com/octo/CAPGO_GIT_REMOTE_EMPTY.git\' not found', TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('pull', 1, m('REMOTE_EMPTY'), TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('pull', 1, m('MERGE_CONFLICT'), TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'merge_conflict' })
    expect(summarizeGitSync('pull', 1, m('PENDING_MERGE'), TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'pending_merge' })
    expect(summarizeGitSync('pull', 1, m('BRANCH_MISSING'), TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'branch_missing' })
    expect(summarizeGitSync('pull', 128, 'fatal', TOKEN, TEST_SYNC_NONCE)).toMatchObject({ ok: false, status: 'failed' })
  })
})

// Strip inherited Git repository-location env vars (e.g. GIT_INDEX_FILE from a git hook)
// so temporary test repositories never touch the caller's repo.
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

// Runs the real scripts with git against a local bare repository standing in for GitHub.
const hasGit = spawnSync('git', ['--version']).status === 0
describe.runIf(hasGit)('terminal git sync script', () => {
  let root = ''
  let remote = ''
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'capgo-git-sync-'))
    remote = join(root, 'remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', remote])
  })
  afterAll(() => {
    if (root)
      rmSync(root, { recursive: true, force: true })
  })

  // Stands in for the root-only metadata folder of each sandbox (TERMINAL_GIT_DIR).
  const gitDir = (workspace: string) => `${workspace}.gitdir`
  const activeScopeDir = (workspace: string) => join(gitDir(workspace), 'scopes', readFileSync(join(gitDir(workspace), '.active-key'), 'utf8').trim())
  const activeMirrorDir = (workspace: string) => join(gitDir(workspace), 'mirrors', readFileSync(join(gitDir(workspace), '.active-key'), 'utf8').trim())
  function run(action: 'push' | 'pull', workspace: string, message?: string, repository = remote, branch = 'main') {
    const env = { ...sanitizedGitEnv(), ...gitSyncEnv({ action, repository: 'octo/app', branch, token: TOKEN, message }), CAPGO_GIT_REPOSITORY_URL: repository, CAPGO_GIT_DIR: gitDir(workspace), CAPGO_SYNC_NONCE: TEST_SYNC_NONCE }
    const script = buildGitSyncScript(action).replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    const result = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
    return summarizeGitSync(action, result.status ?? -1, `${result.stdout}${result.stderr}`, TOKEN, TEST_SYNC_NONCE)
  }
  function runRepair(workspace: string) {
    const env = { ...sanitizedGitEnv(), CAPGO_GIT_DIR: gitDir(workspace) }
    const script = buildRepairWorkspaceOwnershipScript().replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    return spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
  }
  function runPruneNulOnScope(workspace: string, scopeDir: string) {
    const pull = buildGitSyncScript('pull')
    const blockStart = pull.indexOf('g_ws() {')
    const blockEnd = pull.indexOf('require_unlocked_scope()')
    const gitAndPrune = pull.slice(blockStart, blockEnd)
    const env = { ...sanitizedGitEnv(), CAPGO_GIT_DIR: gitDir(workspace) }
    const script = [
      `GIT_BASE='${gitDir(workspace)}'`,
      `GIT_WORK_TREE='${workspace}'`,
      'export GIT_WORK_TREE',
      `cd '${workspace}'`,
      gitAndPrune,
      `scope_ws '${scopeDir}' ls-tree -r -z HEAD > tree-list && prune_nul switch '${scopeDir}' HEAD tree-list`,
    ].join('\n')
    return spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
  }

  it('pushes a fresh workspace, restores it elsewhere, and reports an empty repository', () => {
    const empty = mkdtempSync(join(root, 'empty-'))
    expect(run('pull', empty)).toMatchObject({ ok: true, status: 'remote_empty' })

    const first = mkdtempSync(join(root, 'first-'))
    writeFileSync(join(first, 'index.html'), '<h1>v1</h1>')
    execFileSync('mkdir', ['-p', join(first, 'node_modules/x')])
    writeFileSync(join(first, 'node_modules/x/big.js'), 'x')
    const pushed = run('push', first, 'First version')
    expect(pushed).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('test', ['-e', join(first, '.gitignore')]).status).not.toBe(0)
    expect(readFileSync(join(activeScopeDir(first), 'info/exclude'), 'utf8')).toContain('node_modules/')

    const second = mkdtempSync(join(root, 'second-'))
    const pulled = run('pull', second)
    expect(pulled).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    expect(readFileSync(join(second, 'index.html'), 'utf8')).toBe('<h1>v1</h1>')
    const files = runGit(['--git-dir', activeScopeDir(second), 'ls-files'])
    expect(files).not.toContain('node_modules')

    // second pushes v2; first is behind: its push is rejected until it pulls (merge).
    writeFileSync(join(second, 'index.html'), '<h1>v2</h1>')
    expect(run('push', second, 'v2')).toMatchObject({ ok: true, status: 'pushed' })
    writeFileSync(join(first, 'about.html'), 'about')
    expect(run('push', first, 'about')).toMatchObject({ ok: false, status: 'push_rejected' })
    expect(run('pull', first)).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(first, 'index.html'), 'utf8')).toBe('<h1>v2</h1>')
    expect(run('push', first, 'about')).toMatchObject({ ok: true, status: 'pushed' })
  })

  it('reports an unreadable repository and a missing branch as failures', () => {
    const seededRemote = join(root, 'missing-branch-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', seededRemote])
    const seed = mkdtempSync(join(root, 'missing-branch-seed-'))
    writeFileSync(join(seed, 'README.md'), 'seed')
    expect(run('push', seed, 'seed main', seededRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })

    const workspace = mkdtempSync(join(root, 'unreadable-'))
    const missing = join(root, 'does-not-exist.git')
    expect(run('pull', workspace, undefined, missing)).toMatchObject({ ok: false, status: 'failed' })
    expect(run('pull', workspace, undefined, seededRemote, 'feature/missing')).toMatchObject({ ok: false, status: 'branch_missing' })
    writeFileSync(join(workspace, 'index.html'), '<h1>v1</h1>')
    // Push to an unreachable repo must be `failed`, not `push_rejected`.
    expect(run('push', workspace, 'init', missing)).toMatchObject({ ok: false, status: 'failed' })
  })

  it('preserves colliding untracked files on initial pull and merges unrelated histories after push_rejected', () => {
    const readmeRemote = join(root, 'readme-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', readmeRemote])
    const seed = mkdtempSync(join(root, 'seed-'))
    writeFileSync(join(seed, 'README.md'), '# Existing repo\n')
    expect(run('push', seed, 'init readme', readmeRemote)).toMatchObject({ ok: true, status: 'pushed' })

    // Initial pull refuses to silently overwrite an untracked colliding file.
    const colliding = mkdtempSync(join(root, 'colliding-'))
    writeFileSync(join(colliding, 'README.md'), '# Unsaved local draft\n')
    expect(run('pull', colliding, undefined, readmeRemote)).toMatchObject({ ok: false, status: 'failed' })
    expect(readFileSync(join(colliding, 'README.md'), 'utf8')).toBe('# Unsaved local draft\n')

    // A fresh workspace that pushed first (unrelated root commit) can pull to merge the remote README, then push.
    const fresh = mkdtempSync(join(root, 'fresh-unrelated-'))
    writeFileSync(join(fresh, 'app.html'), '<h1>app</h1>')
    expect(run('push', fresh, 'first app', readmeRemote)).toMatchObject({ ok: false, status: 'push_rejected' })
    expect(run('pull', fresh, undefined, readmeRemote)).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(fresh, 'README.md'), 'utf8')).toBe('# Existing repo\n')
    expect(run('push', fresh, 'merge', readmeRemote)).toMatchObject({ ok: true, status: 'pushed' })
  })

  it('does not follow a dangling .gitignore symlink when pushing', () => {
    const symRemote = join(root, 'sym-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', symRemote])
    const workspace = mkdtempSync(join(root, 'dangling-'))
    const outsideTarget = join(root, 'must-not-be-created')
    symlinkSync(outsideTarget, join(workspace, '.gitignore'))
    writeFileSync(join(workspace, 'index.html'), '<h1>hi</h1>')
    expect(run('push', workspace, 'init', symRemote)).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('test', ['-e', outsideTarget]).status).not.toBe(0)
  })

  it('lists conflicted files and commits the merge on the next push', () => {
    const conflictRemote = join(root, 'conflict-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', conflictRemote])
    const a = mkdtempSync(join(root, 'conflict-a-'))
    writeFileSync(join(a, 'page.html'), 'base')
    expect(run('push', a, 'base', conflictRemote)).toMatchObject({ ok: true })
    const b = mkdtempSync(join(root, 'conflict-b-'))
    expect(run('pull', b, undefined, conflictRemote)).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(b, 'page.html'), 'from b')
    expect(run('push', b, 'b', conflictRemote)).toMatchObject({ ok: true })
    writeFileSync(join(a, 'page.html'), 'from a')
    expect(run('push', a, 'a', conflictRemote)).toMatchObject({ ok: false, status: 'push_rejected' })
    const conflict = run('pull', a, undefined, conflictRemote)
    expect(conflict).toMatchObject({ ok: false, status: 'merge_conflict' })
    expect(conflict.output).toContain('page.html')
    // Calling pull again while a merge is pending reports pending_merge instead of a new conflict.
    writeFileSync(join(a, 'page.html'), 'merged')
    expect(run('pull', a, undefined, conflictRemote)).toMatchObject({ ok: false, status: 'pending_merge' })
    expect(run('push', a, 'merge', conflictRemote)).toMatchObject({ ok: true, status: 'pushed' })
    const parents = runGit(['--git-dir', conflictRemote, 'rev-list', '--parents', '-n', '1', 'main']).trim().split(' ')
    expect(parents).toHaveLength(3)

    // Resolving a conflict by keeping the local version (tree identical to HEAD) must still create the merge commit.
    expect(run('pull', b, undefined, conflictRemote)).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(b, 'page.html'), 'from b2')
    expect(run('push', b, 'b2', conflictRemote)).toMatchObject({ ok: true, status: 'pushed' })
    writeFileSync(join(a, 'page.html'), 'keep local')
    expect(run('push', a, 'a2', conflictRemote)).toMatchObject({ ok: false, status: 'push_rejected' })
    expect(run('pull', a, undefined, conflictRemote)).toMatchObject({ ok: false, status: 'merge_conflict' })
    writeFileSync(join(a, 'page.html'), 'keep local')
    expect(run('push', a, 'keep local merge', conflictRemote)).toMatchObject({ ok: true, status: 'pushed' })
    const keepLocalParents = runGit(['--git-dir', conflictRemote, 'rev-list', '--parents', '-n', '1', 'main']).trim().split(' ')
    expect(keepLocalParents).toHaveLength(3)
  })

  it('never reads git metadata planted in the workspace', () => {
    const plantedRemote = join(root, 'planted-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', plantedRemote])
    const workspace = mkdtempSync(join(root, 'planted-'))
    writeFileSync(join(workspace, 'a.txt'), 'a')
    const marker = join(root, 'planted-ran')
    // A workspace .git with a hook, a config running commands, and a commondir pointing at
    // another config: none of it may be used by the root git process.
    const evil = join(root, 'evil-common')
    execFileSync('mkdir', ['-p', join(workspace, '.git/hooks'), evil])
    writeFileSync(join(workspace, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    writeFileSync(join(workspace, '.git/config'), `[core]\n\tfsmonitor = touch '${marker}' #\n[filter "x"]\n\tclean = touch '${marker}' #\n`)
    writeFileSync(join(workspace, '.git/commondir'), evil)
    writeFileSync(join(evil, 'config'), `[filter "x"]\n\tclean = touch '${marker}' #\n`)
    writeFileSync(join(workspace, '.gitattributes'), '* filter=x\n')
    expect(run('push', workspace, 'a', plantedRemote)).toMatchObject({ ok: true, status: 'pushed' })
    writeFileSync(join(workspace, 'b.txt'), 'b')
    expect(run('push', workspace, 'b', plantedRemote)).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('test', ['-e', marker]).status).not.toBe(0)
    const files = runGit(['--git-dir', plantedRemote, 'ls-tree', '-r', '--name-only', 'main'])
    expect(files).not.toContain('.git/')
    expect(files).toContain('b.txt')
  })

  it('keeps network git on the root mirror when scope gitdir config is poisoned', () => {
    const mirrorRemote = join(root, 'mirror-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', mirrorRemote])
    const workspace = mkdtempSync(join(root, 'mirror-poison-'))
    writeFileSync(join(workspace, 'a.txt'), 'a')
    expect(run('push', workspace, 'a', mirrorRemote)).toMatchObject({ ok: true, status: 'pushed' })
    const scope = activeScopeDir(workspace)
    writeFileSync(join(scope, 'config'), '[remote "evil"]\n\turl = https://example.com/\n')
    execFileSync('mkdir', ['-p', join(scope, 'hooks')])
    writeFileSync(join(scope, 'hooks', 'pre-push'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const mirror = activeMirrorDir(workspace)
    expect(readFileSync(join(mirror, 'config'), 'utf8')).not.toContain('evil')
    writeFileSync(join(workspace, 'b.txt'), 'b')
    expect(run('push', workspace, 'b', mirrorRemote)).toMatchObject({ ok: true, status: 'pushed' })
  })

  it('fetches refs/heads/<branch> even when a same-named tag points to a different commit', () => {
    const tagRemote = join(root, 'tag-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', tagRemote])
    const writer = mkdtempSync(join(root, 'tag-writer-'))
    writeFileSync(join(writer, 'version.txt'), 'v1-tagged')
    const firstPush = run('push', writer, 'v1', tagRemote)
    expect(firstPush).toMatchObject({ ok: true, status: 'pushed' })
    // Create a tag named "main" pointing to v1 while advancing refs/heads/main to v2.
    runGit(['--git-dir', tagRemote, 'update-ref', 'refs/tags/main', firstPush.commit!])
    writeFileSync(join(writer, 'version.txt'), 'v2-branch')
    const secondPush = run('push', writer, 'v2', tagRemote)
    expect(secondPush).toMatchObject({ ok: true, status: 'pushed' })

    const reader = mkdtempSync(join(root, 'tag-reader-'))
    const pulled = run('pull', reader, undefined, tagRemote, 'main')
    expect(pulled).toMatchObject({ ok: true, status: 'pulled', commit: secondPush.commit })
    expect(readFileSync(join(reader, 'version.txt'), 'utf8')).toBe('v2-branch')
  })

  it('resets git metadata when syncing to a different repository so old history is never pushed', () => {
    const repoA = join(root, 'repo-a.git')
    const repoB = join(root, 'repo-b.git')
    runGit(['init', '-q', '--bare', '-b', 'main', repoA])
    runGit(['init', '-q', '--bare', '-b', 'main', repoB])
    const workspace = mkdtempSync(join(root, 'switch-repo-'))
    writeFileSync(join(workspace, 'secret-from-a.txt'), 'old history secret')
    expect(run('push', workspace, 'commit 1 in A', repoA)).toMatchObject({ ok: true, status: 'pushed' })
    rmSync(join(workspace, 'secret-from-a.txt'))
    writeFileSync(join(workspace, 'app.txt'), 'clean file for B')
    expect(run('push', workspace, 'commit 2 in A', repoA)).toMatchObject({ ok: true, status: 'pushed' })

    // Switching the session to a new empty repository B must not push repo A's earlier commits.
    expect(run('push', workspace, 'initial B', repoB)).toMatchObject({ ok: true, status: 'pushed' })
    const logB = runGit(['--git-dir', repoB, 'rev-list', '--count', 'main']).trim()
    expect(logB).toBe('1')
    const allFilesEverInB = runGit(['--git-dir', repoB, 'log', '--all', '--name-only', '--pretty=format:'])
    expect(allFilesEverInB).not.toContain('secret-from-a.txt')
    expect(allFilesEverInB).toContain('app.txt')
  })

  it('keeps unpublished commits in isolated scope metadata when switching to an unreachable repository fails', () => {
    const repoA = join(root, 'keep-a.git')
    runGit(['init', '-q', '--bare', '-b', 'main', repoA])
    const workspace = mkdtempSync(join(root, 'keep-commits-'))
    writeFileSync(join(workspace, 'v1.txt'), 'v1')
    expect(run('push', workspace, 'v1', repoA)).toMatchObject({ ok: true, status: 'pushed' })

    // Create a second commit locally while repo A is temporarily unreadable (push fails after local commit).
    const repoAPaused = join(root, 'keep-a-paused.git')
    execFileSync('mv', [repoA, repoAPaused])
    writeFileSync(join(workspace, 'v2.txt'), 'v2 unpublished')
    expect(run('push', workspace, 'v2 unpublished', repoA)).toMatchObject({ ok: false, status: 'failed' })

    // Attempt to sync to an unreachable repo B: must NOT delete repo A's isolated gitdir.
    const missingB = join(root, 'unreachable-b.git')
    expect(run('pull', workspace, undefined, missingB)).toMatchObject({ ok: false, status: 'failed' })

    // Restore repo A and push again: v2's unpublished commit is preserved and pushes cleanly.
    execFileSync('mv', [repoAPaused, repoA])
    expect(run('push', workspace, 'retry', repoA)).toMatchObject({ ok: true, status: 'pushed' })
    const logA = runGit(['--git-dir', repoA, 'log', '--format=%s', 'main'])
    expect(logA).toContain('v2 unpublished')
  })

  it('binds workspace state to the configured branch and blocks branch switch while dirty', () => {
    const branchRemote = join(root, 'branch-switch.git')
    runGit(['init', '-q', '--bare', '-b', 'main', branchRemote])
    const seedMain = mkdtempSync(join(root, 'seed-main-'))
    writeFileSync(join(seedMain, 'main-only.txt'), 'from main')
    writeFileSync(join(seedMain, 'entry'), 'file on main')
    expect(run('push', seedMain, 'main commit', branchRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const seedRelease = mkdtempSync(join(root, 'seed-release-'))
    writeFileSync(join(seedRelease, 'release-only.txt'), 'from release')
    execFileSync('mkdir', ['-p', join(seedRelease, 'entry')])
    writeFileSync(join(seedRelease, 'entry/child'), 'dir child on release')
    expect(run('push', seedRelease, 'release commit', branchRemote, 'release')).toMatchObject({ ok: true, status: 'pushed' })

    const ws = mkdtempSync(join(root, 'branch-ws-'))
    expect(run('pull', ws, undefined, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })

    // Uncommitted local change blocks switching from main to release.
    writeFileSync(join(ws, 'main-only.txt'), 'dirty edit')
    expect(run('pull', ws, undefined, branchRemote, 'release')).toMatchObject({ ok: false, status: 'failed' })
    expect(readFileSync(join(ws, 'main-only.txt'), 'utf8')).toBe('dirty edit')

    // After pushing main (clean workspace), switching to release checks out release without merging main's history.
    expect(run('push', ws, 'save dirty', branchRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    expect(run('pull', ws, undefined, branchRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'release-only.txt'), 'utf8')).toBe('from release')
    expect(readFileSync(join(ws, 'entry/child'), 'utf8')).toBe('dir child on release')
    writeFileSync(join(ws, 'release-next.txt'), 'next')
    expect(run('push', ws, 'release next', branchRemote, 'release')).toMatchObject({ ok: true, status: 'pushed' })
    const releaseFiles = runGit(['--git-dir', branchRemote, 'ls-tree', '-r', '--name-only', 'release'])
    expect(releaseFiles).not.toContain('main-only.txt')
    expect(releaseFiles).toContain('release-next.txt')

    // Pushing directly to main while the workspace holds release's files is rejected.
    expect(run('push', ws, 'wrong branch push', branchRemote, 'main')).toMatchObject({ ok: false, status: 'failed' })

    // Returning to the cached main scope prunes empty tracked directories (entry/) and restores main's file (entry).
    expect(run('pull', ws, undefined, branchRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(readFileSync(join(ws, 'main-only.txt'), 'utf8')).toBe('dirty edit')
    expect(readFileSync(join(ws, 'entry'), 'utf8')).toBe('file on main')
    expect(spawnSync('test', ['-e', join(ws, 'release-only.txt')]).status).not.toBe(0)
    expect(spawnSync('test', ['-e', join(ws, 'release-next.txt')]).status).not.toBe(0)
    expect(run('push', ws, 'still main', branchRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const mainFiles = runGit(['--git-dir', branchRemote, 'ls-tree', '-r', '--name-only', 'main'])
    expect(mainFiles).toContain('main-only.txt')
    expect(mainFiles).not.toContain('release-only.txt')
  })

  it('preserves ignored local files on pull during both fresh checkout and merge', () => {
    const ignRemote = join(root, 'ignored-remote.git')
    runGit(['init', '-q', '--bare', '-b', 'main', ignRemote])
    const seed = mkdtempSync(join(root, 'ign-seed-'))
    writeFileSync(join(seed, '.gitignore'), 'config.local\n')
    writeFileSync(join(seed, 'app.txt'), 'v1')
    expect(run('push', seed, 'base', ignRemote)).toMatchObject({ ok: true, status: 'pushed' })

    // Existing workspace pulls base, creates ignored config.local.
    const ws = mkdtempSync(join(root, 'ign-ws-'))
    expect(run('pull', ws, undefined, ignRemote)).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(ws, 'config.local'), 'LOCAL_SECRET=keep')

    // Another contributor force-adds config.local to the remote branch.
    const other = mkdtempSync(join(root, 'ign-other-'))
    expect(run('pull', other, undefined, ignRemote)).toMatchObject({ ok: true, status: 'pulled' })
    writeFileSync(join(other, 'config.local'), 'REMOTE_OVERWRITE')
    runGit(['--git-dir', activeScopeDir(other), '--work-tree', other, 'add', '-f', 'config.local'])
    expect(run('push', other, 'add tracked config.local', ignRemote)).toMatchObject({ ok: true, status: 'pushed' })

    // Merge pull refuses to overwrite ignored local file.
    const mergePull = run('pull', ws, undefined, ignRemote)
    expect(mergePull).toMatchObject({ ok: false, status: 'failed' })
    expect(mergePull.output).toContain('config.local')
    expect(readFileSync(join(ws, 'config.local'), 'utf8')).toBe('LOCAL_SECRET=keep')

    // Fresh checkout pull also refuses to overwrite ignored local file.
    const fresh = mkdtempSync(join(root, 'ign-fresh-'))
    writeFileSync(join(fresh, '.gitignore'), 'config.local\n')
    writeFileSync(join(fresh, 'config.local'), 'FRESH_LOCAL_SECRET')
    const freshPull = run('pull', fresh, undefined, ignRemote)
    expect(freshPull).toMatchObject({ ok: false, status: 'failed' })
    expect(readFileSync(join(fresh, 'config.local'), 'utf8')).toBe('FRESH_LOCAL_SECRET')

    // Returning to a cached branch whose tracked file `z` collides with an ignored `z/keep`
    // aborts cleanly without leaving stray files from the target branch in the active branch.
    const dirCollisionRemote = join(root, 'dir-collision.git')
    runGit(['init', '-q', '--bare', '-b', 'main', dirCollisionRemote])
    const mainSeed = mkdtempSync(join(root, 'dc-main-'))
    writeFileSync(join(mainSeed, 'a'), 'from main a')
    writeFileSync(join(mainSeed, 'z'), 'from main z')
    expect(run('push', mainSeed, 'main', dirCollisionRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const relSeed = mkdtempSync(join(root, 'dc-rel-'))
    writeFileSync(join(relSeed, '.gitignore'), 'z/\n')
    writeFileSync(join(relSeed, 'rel.txt'), 'release')
    expect(run('push', relSeed, 'release', dirCollisionRemote, 'release')).toMatchObject({ ok: true, status: 'pushed' })

    const dcWs = mkdtempSync(join(root, 'dc-ws-'))
    expect(run('pull', dcWs, undefined, dirCollisionRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('pull', dcWs, undefined, dirCollisionRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    execFileSync('mkdir', ['-p', join(dcWs, 'z')])
    writeFileSync(join(dcWs, 'z/keep'), 'KEEP_ME')
    expect(run('pull', dcWs, undefined, dirCollisionRemote, 'main')).toMatchObject({ ok: false, status: 'failed' })
    expect(readFileSync(join(dcWs, 'z/keep'), 'utf8')).toBe('KEEP_ME')
    expect(readFileSync(join(dcWs, 'rel.txt'), 'utf8')).toBe('release')
    expect(spawnSync('test', ['-e', join(dcWs, 'a')]).status).not.toBe(0)
  })

  it('creates a missing remote branch from an active workspace without breaking existing-branch protection', () => {
    const remote = join(root, 'create-branch.git')
    runGit(['init', '-q', '--bare', '-b', 'main', remote])
    const seed = mkdtempSync(join(root, 'cb-seed-'))
    writeFileSync(join(seed, 'app.txt'), 'main v1')
    const mainPush = run('push', seed, 'main v1', remote, 'main')
    expect(mainPush).toMatchObject({ ok: true, status: 'pushed' })

    // Sync main, then switch configured branch to a new branch that does not exist on remote yet.
    const ws = mkdtempSync(join(root, 'cb-ws-'))
    expect(run('pull', ws, undefined, remote, 'main')).toMatchObject({ ok: true, status: 'pulled', commit: mainPush.commit })
    expect(run('pull', ws, undefined, remote, 'feature-clean')).toMatchObject({ ok: false, status: 'branch_missing' })

    // Pushing from the clean workspace creates feature-clean inheriting main's exact commit (no orphan history).
    const cleanCreate = run('push', ws, 'create clean branch', remote, 'feature-clean')
    expect(cleanCreate).toMatchObject({ ok: true, status: 'pushed', commit: mainPush.commit })
    expect(runGit(['--git-dir', remote, 'rev-parse', 'refs/heads/feature-clean']).trim()).toBe(mainPush.commit)

    // Editing in workspace and pushing to another new branch commits the delta on top of feature-clean/main.
    writeFileSync(join(ws, 'feature.txt'), 'from dirty branch')
    const dirtyCreate = run('push', ws, 'feature work', remote, 'feature-dirty')
    expect(dirtyCreate).toMatchObject({ ok: true, status: 'pushed' })
    expect(dirtyCreate.commit).not.toBe(mainPush.commit)
    const dirtyParent = runGit(['--git-dir', remote, 'rev-parse', 'refs/heads/feature-dirty^']).trim()
    expect(dirtyParent).toBe(mainPush.commit)

    // Pushing to an existing remote branch (main) while active on feature-dirty is still rejected.
    expect(run('push', ws, 'wrong branch', remote, 'main')).toMatchObject({ ok: false, status: 'failed' })
    expect(runGit(['--git-dir', remote, 'rev-parse', 'refs/heads/main']).trim()).toBe(mainPush.commit)

    // Returning to main restores main cleanly without feature.txt.
    expect(run('pull', ws, undefined, remote, 'main')).toMatchObject({ ok: true, status: 'pulled', commit: mainPush.commit })
    expect(spawnSync('test', ['-e', join(ws, 'feature.txt')]).status).not.toBe(0)

    // If feature-dirty is deleted on the remote, pushing to feature-dirty from main is rejected
    // because this session already holds local history for feature-dirty.
    runGit(['--git-dir', remote, 'branch', '-D', 'feature-dirty'])
    const deletedReuse = run('push', ws, 'reuse deleted', remote, 'feature-dirty')
    expect(deletedReuse).toMatchObject({ ok: false, status: 'failed' })
    expect(deletedReuse.output).toContain('local history')
  })

  it('blocks direct push when returning to a cached repository and handles quoted ignored files, merge refusal rollback, and interrupted switches', () => {
    // 1. Returning to cached repo A after pulling repo B must reject a direct push until A is pulled.
    const repoA = join(root, 'cached-a.git')
    const repoB = join(root, 'cached-b.git')
    runGit(['init', '-q', '--bare', '-b', 'main', repoA])
    runGit(['init', '-q', '--bare', '-b', 'main', repoB])
    const seedA = mkdtempSync(join(root, 'ca-seed-'))
    writeFileSync(join(seedA, 'a-only.txt'), 'repo A')
    expect(run('push', seedA, 'init A', repoA)).toMatchObject({ ok: true, status: 'pushed' })
    const seedB = mkdtempSync(join(root, 'cb-seed-'))
    writeFileSync(join(seedB, 'b-only.txt'), 'repo B')
    expect(run('push', seedB, 'init B', repoB)).toMatchObject({ ok: true, status: 'pushed' })

    const ws = mkdtempSync(join(root, 'cached-return-'))
    expect(run('pull', ws, undefined, repoA)).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('pull', ws, undefined, repoB)).toMatchObject({ ok: true, status: 'pulled' })
    expect(run('push', ws, 'overwrite A with B', repoA)).toMatchObject({ ok: false, status: 'failed' })
    const aFiles = runGit(['--git-dir', repoA, 'ls-tree', '-r', '--name-only', 'main'])
    expect(aFiles).toContain('a-only.txt')
    expect(aFiles).not.toContain('b-only.txt')

    // 2. Ignored file with double-quote in filename inside colliding dir `z/a"b` must still abort pull.
    const quoteRemote = join(root, 'quote-collision.git')
    runGit(['init', '-q', '--bare', '-b', 'main', quoteRemote])
    const qMain = mkdtempSync(join(root, 'q-main-'))
    writeFileSync(join(qMain, 'z'), 'tracked file z')
    expect(run('push', qMain, 'main z', quoteRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const qRel = mkdtempSync(join(root, 'q-rel-'))
    writeFileSync(join(qRel, '.gitignore'), 'z/\n')
    writeFileSync(join(qRel, 'rel.txt'), 'release')
    expect(run('push', qRel, 'rel', quoteRemote, 'release')).toMatchObject({ ok: true, status: 'pushed' })
    const qWs = mkdtempSync(join(root, 'q-ws-'))
    expect(run('pull', qWs, undefined, quoteRemote, 'release')).toMatchObject({ ok: true, status: 'pulled' })
    execFileSync('mkdir', ['-p', join(qWs, 'z')])
    writeFileSync(join(qWs, 'z/a"b'), 'KEEP_QUOTED')
    expect(run('pull', qWs, undefined, quoteRemote, 'main')).toMatchObject({ ok: false, status: 'failed' })
    expect(readFileSync(join(qWs, 'z/a"b'), 'utf8')).toBe('KEEP_QUOTED')

    // 3. Simulated SIGKILL mid-switch (.switch-in-progress present, tracked files removed):
    // buildRepairWorkspaceOwnershipScript() restores both the active scope's files AND its active metadata.
    const activeKey = readFileSync(join(gitDir(qWs), '.active-key'), 'utf8').trim()
    rmSync(join(qWs, 'rel.txt'))
    writeFileSync(join(gitDir(qWs), '.active-key'), 'stale-target-key')
    writeFileSync(join(gitDir(qWs), '.switch-in-progress'), `${activeKey}\nnonexistent-target\n${quoteRemote}\nrelease\n`)
    expect(spawnSync('test', ['-e', join(qWs, 'rel.txt')]).status).not.toBe(0)
    expect(runRepair(qWs).status).toBe(0)
    expect(readFileSync(join(qWs, 'rel.txt'), 'utf8')).toBe('release')
    expect(readFileSync(join(gitDir(qWs), '.active-key'), 'utf8').trim()).toBe(activeKey)
    expect(spawnSync('test', ['-e', join(gitDir(qWs), '.switch-in-progress')]).status).not.toBe(0)

    // 4. Committed switch journal (.switch-committed present) rolls forward active metadata instead of rolling back files.
    writeFileSync(join(gitDir(qWs), '.switch-in-progress'), `some-old-key\n${activeKey}\n${quoteRemote}\nmain\n`)
    writeFileSync(join(gitDir(qWs), '.switch-committed'), `${activeKey}\n${quoteRemote}\nrelease\n`)
    writeFileSync(join(gitDir(qWs), '.active-key'), 'some-old-key')
    expect(runRepair(qWs).status).toBe(0)
    expect(readFileSync(join(qWs, 'rel.txt'), 'utf8')).toBe('release')
    expect(readFileSync(join(gitDir(qWs), '.active-key'), 'utf8').trim()).toBe(activeKey)
    expect(spawnSync('test', ['-e', join(gitDir(qWs), '.switch-committed')]).status).not.toBe(0)

    // 5. Blocked rollback on a multi-file scope restores unblocked files, keeps .switch-in-progress,
    // protects the obstructing file, and succeeds cleanly on retry once the obstruction is removed.
    const retryRemote = join(root, 'retry-recovery.git')
    runGit(['init', '-q', '--bare', '-b', 'main', retryRemote])
    const retrySeed = mkdtempSync(join(root, 'rr-seed-'))
    writeFileSync(join(retrySeed, 'a.txt'), 'file-a')
    writeFileSync(join(retrySeed, 'b.txt'), 'file-b')
    expect(run('push', retrySeed, 'two files', retryRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const rrWs = mkdtempSync(join(root, 'rr-ws-'))
    expect(run('pull', rrWs, undefined, retryRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const rrKey = readFileSync(join(gitDir(rrWs), '.active-key'), 'utf8').trim()
    rmSync(join(rrWs, 'a.txt'))
    writeFileSync(join(rrWs, 'b.txt'), 'USER_OBSTRUCTION')
    writeFileSync(join(gitDir(rrWs), '.switch-in-progress'), `${rrKey}\nnonexistent-target\n${retryRemote}\nmain\n`)
    // Attempt 1: restores a.txt, refuses to overwrite b.txt, keeps .switch-in-progress.
    expect(runRepair(rrWs).status).not.toBe(0)
    expect(readFileSync(join(rrWs, 'a.txt'), 'utf8')).toBe('file-a')
    expect(readFileSync(join(rrWs, 'b.txt'), 'utf8')).toBe('USER_OBSTRUCTION')
    expect(spawnSync('test', ['-e', join(gitDir(rrWs), '.switch-in-progress')]).status).toBe(0)
    // Attempt 2 after removing b.txt: recognizes already-restored a.txt, restores b.txt, clears marker!
    rmSync(join(rrWs, 'b.txt'))
    expect(runRepair(rrWs).status).toBe(0)
    expect(readFileSync(join(rrWs, 'a.txt'), 'utf8')).toBe('file-a')
    expect(readFileSync(join(rrWs, 'b.txt'), 'utf8')).toBe('file-b')
    expect(spawnSync('test', ['-e', join(gitDir(rrWs), '.switch-in-progress')]).status).not.toBe(0)

    // 6. Preflight ls-remote on branch creation runs from root-owned GIT_BASE (ignores planted workspace .git)
    // and uses an empty-ref --force-with-lease guard; cached-scope merge refusal calls restore_prev.
    const plantedMarker = join(root, 'preflight-planted-ran')
    execFileSync('mkdir', ['-p', join(qWs, '.git')])
    writeFileSync(join(qWs, '.git/config'), `[core]\n\trepositoryformatversion = 0\n[credential]\n\thelper = !touch '${plantedMarker}'\n`)
    expect(run('push', qWs, 'branch with planted git', quoteRemote, 'feature-from-release')).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('test', ['-e', plantedMarker]).status).not.toBe(0)
    expect(buildGitSyncScript('push')).toContain('cd "$GIT_BASE" && unset GIT_DIR GIT_WORK_TREE && g_net ls-remote')
    expect(buildGitSyncScript('push')).toContain('--force-with-lease=refs/heads/$CAPGO_GIT_BRANCH:')
    expect(buildGitSyncScript('pull')).toContain('capgo_sync_line "MERGE_CONFLICT"; else restore_prev; fi; exit 1')

    // 7. Confined pruning refuses to follow a symlinked directory out of the workspace.
    const outsideDir = mkdtempSync(join(root, 'outside-target-'))
    const outsideFile = join(outsideDir, 'precious.txt')
    writeFileSync(outsideFile, 'DO_NOT_DELETE')
    const symPruneRemote = join(root, 'sym-prune.git')
    runGit(['init', '-q', '--bare', '-b', 'main', symPruneRemote])
    const spSeedA = mkdtempSync(join(root, 'sp-a-'))
    execFileSync('mkdir', ['-p', join(spSeedA, 'sub')])
    writeFileSync(join(spSeedA, 'sub/precious.txt'), 'tracked in sub')
    expect(run('push', spSeedA, 'a', symPruneRemote, 'main')).toMatchObject({ ok: true, status: 'pushed' })
    const spSeedB = mkdtempSync(join(root, 'sp-b-'))
    writeFileSync(join(spSeedB, 'other.txt'), 'b')
    expect(run('push', spSeedB, 'b', symPruneRemote, 'other')).toMatchObject({ ok: true, status: 'pushed' })
    const spWs = mkdtempSync(join(root, 'sp-ws-'))
    expect(run('pull', spWs, undefined, symPruneRemote, 'main')).toMatchObject({ ok: true, status: 'pulled' })
    const mainScope = activeScopeDir(spWs)
    rmSync(join(spWs, 'sub'), { recursive: true, force: true })
    symlinkSync(outsideDir, join(spWs, 'sub'))
    const pruneFailed = runPruneNulOnScope(spWs, mainScope)
    expect(pruneFailed.status).not.toBe(0)
    expect(`${pruneFailed.stdout}${pruneFailed.stderr}`).toContain('CAPGO_PRUNE_FAILED')
    expect(readFileSync(outsideFile, 'utf8')).toBe('DO_NOT_DELETE')
  })

  it('switches away from a branch with an uninitialized submodule', () => {
    const linkRemote = join(root, 'gitlink.git')
    runGit(['init', '-q', '--bare', '-b', 'main', linkRemote])
    const seed = mkdtempSync(join(root, 'gitlink-seed-'))
    writeFileSync(join(seed, 'other.txt'), 'other')
    expect(run('push', seed, 'other', linkRemote, 'other').ok).toBe(true)
    const ws = mkdtempSync(join(root, 'gitlink-ws-'))
    writeFileSync(join(ws, 'main.txt'), 'main')
    expect(run('push', ws, 'main', linkRemote).ok).toBe(true)
    execFileSync('mkdir', ['-p', join(ws, 'libs/sub')])
    runGit(['--git-dir', activeScopeDir(ws), '--work-tree', ws, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},libs/sub`])
    expect(run('push', ws, 'submodule', linkRemote).ok).toBe(true)

    const switched = run('pull', ws, undefined, linkRemote, 'other')
    expect(switched.ok, switched.output).toBe(true)
    expect(existsSync(join(ws, 'libs'))).toBe(false)
    const back = run('pull', ws, undefined, linkRemote)
    expect(back.ok, back.output).toBe(true)
    expect(existsSync(join(ws, 'libs/sub'))).toBe(true)
  })
})
