import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { TERMINAL_WORKSPACE_ROOT } from '../cloudflare_workers/terminal/lib/constants.ts'
import { buildGitSyncScript, buildRepairWorkspaceOwnershipScript, gitSyncEnv, parseGitSyncRequest, scrubGitOutput, summarizeGitSync } from '../cloudflare_workers/terminal/lib/git_sync.ts'

const TOKEN = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'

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
      expect(script).toContain('GIT_DIR="${CAPGO_GIT_DIR:-/var/lib/capgo-git/repo}"')
      expect(script).toContain('chown -R -h -P 1000:1000 .')
    }
    expect(buildRepairWorkspaceOwnershipScript()).toContain('[ ! -L /workspace/project ]')
    expect(buildRepairWorkspaceOwnershipScript()).toContain('chown -R -h -P 1000:1000 /workspace/project')
    const env = gitSyncEnv(request)
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader')
    expect(env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${btoa(`x-access-token:${TOKEN}`)}`)
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null')
    expect(env.CAPGO_GIT_REPOSITORY_URL).toBe('https://github.com/octo/app.git')
  })

  it('scrubs the token and maps statuses', () => {
    const leaked = `remote: ${TOKEN}\nAuthorization: basic ${btoa(`x-access-token:${TOKEN}`)}`
    expect(scrubGitOutput(leaked, TOKEN)).not.toContain(TOKEN)
    expect(scrubGitOutput(leaked, TOKEN)).not.toContain(btoa(`x-access-token:${TOKEN}`))
    expect(summarizeGitSync('push', 0, 'CAPGO_GIT_COMMIT=abc1234\n', TOKEN)).toMatchObject({ ok: true, status: 'pushed', commit: 'abc1234' })
    expect(summarizeGitSync('push', 1, 'rejected\nCAPGO_GIT_PUSH_REJECTED', TOKEN)).toMatchObject({ ok: false, status: 'push_rejected', output: 'rejected' })
    expect(summarizeGitSync('pull', 0, 'CAPGO_GIT_REMOTE_EMPTY', TOKEN)).toMatchObject({ ok: true, status: 'remote_empty' })
    // A repository URL or error containing the marker string with a non-zero exit must still fail.
    expect(summarizeGitSync('pull', 128, 'fatal: repository \'https://github.com/octo/CAPGO_GIT_REMOTE_EMPTY.git\' not found', TOKEN)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('pull', 1, 'CAPGO_GIT_REMOTE_EMPTY', TOKEN)).toMatchObject({ ok: false, status: 'failed' })
    expect(summarizeGitSync('pull', 1, 'CAPGO_GIT_MERGE_CONFLICT', TOKEN)).toMatchObject({ ok: false, status: 'merge_conflict' })
    expect(summarizeGitSync('pull', 1, 'CAPGO_GIT_PENDING_MERGE', TOKEN)).toMatchObject({ ok: false, status: 'pending_merge' })
    expect(summarizeGitSync('pull', 1, 'CAPGO_GIT_BRANCH_MISSING', TOKEN)).toMatchObject({ ok: false, status: 'branch_missing' })
    expect(summarizeGitSync('pull', 128, 'fatal', TOKEN)).toMatchObject({ ok: false, status: 'failed' })
  })
})

// Runs the real scripts with git against a local bare repository standing in for GitHub.
const hasGit = spawnSync('git', ['--version']).status === 0
describe.runIf(hasGit)('terminal git sync script', () => {
  const root = mkdtempSync(join(tmpdir(), 'capgo-git-sync-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const remote = join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])

  // Stands in for the root-only metadata folder of each sandbox (TERMINAL_GIT_DIR).
  const gitDir = (workspace: string) => `${workspace}.gitdir`
  function run(action: 'push' | 'pull', workspace: string, message?: string, repository = remote, branch = 'main') {
    const env = { ...process.env, ...gitSyncEnv({ action, repository: 'octo/app', branch, token: TOKEN, message }), CAPGO_GIT_REPOSITORY_URL: repository, CAPGO_GIT_DIR: gitDir(workspace) }
    const script = buildGitSyncScript(action).replaceAll(TERMINAL_WORKSPACE_ROOT, `'${workspace}'`)
    const result = spawnSync('sh', ['-c', script], { env, encoding: 'utf8' })
    return summarizeGitSync(action, result.status ?? -1, `${result.stdout}${result.stderr}`, TOKEN)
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
    expect(readFileSync(join(gitDir(first), 'info/exclude'), 'utf8')).toContain('node_modules/')

    const second = mkdtempSync(join(root, 'second-'))
    const pulled = run('pull', second)
    expect(pulled).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    expect(readFileSync(join(second, 'index.html'), 'utf8')).toBe('<h1>v1</h1>')
    const files = execFileSync('git', ['--git-dir', gitDir(second), 'ls-files'], { encoding: 'utf8' })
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
    const workspace = mkdtempSync(join(root, 'unreadable-'))
    const missing = join(root, 'does-not-exist.git')
    expect(run('pull', workspace, undefined, missing)).toMatchObject({ ok: false, status: 'failed' })
    expect(run('pull', workspace, undefined, remote, 'feature/missing')).toMatchObject({ ok: false, status: 'branch_missing' })
    writeFileSync(join(workspace, 'index.html'), '<h1>v1</h1>')
    // Push to an unreachable repo must be `failed`, not `push_rejected`.
    expect(run('push', workspace, 'init', missing)).toMatchObject({ ok: false, status: 'failed' })
  })

  it('preserves colliding untracked files on initial pull and merges unrelated histories after push_rejected', () => {
    const readmeRemote = join(root, 'readme-remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', readmeRemote])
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
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', symRemote])
    const workspace = mkdtempSync(join(root, 'dangling-'))
    const outsideTarget = join(root, 'must-not-be-created')
    symlinkSync(outsideTarget, join(workspace, '.gitignore'))
    writeFileSync(join(workspace, 'index.html'), '<h1>hi</h1>')
    expect(run('push', workspace, 'init', symRemote)).toMatchObject({ ok: true, status: 'pushed' })
    expect(spawnSync('test', ['-e', outsideTarget]).status).not.toBe(0)
  })

  it('lists conflicted files and commits the merge on the next push', () => {
    const conflictRemote = join(root, 'conflict-remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', conflictRemote])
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
    const parents = execFileSync('git', ['--git-dir', conflictRemote, 'rev-list', '--parents', '-n', '1', 'main'], { encoding: 'utf8' }).trim().split(' ')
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
    const keepLocalParents = execFileSync('git', ['--git-dir', conflictRemote, 'rev-list', '--parents', '-n', '1', 'main'], { encoding: 'utf8' }).trim().split(' ')
    expect(keepLocalParents).toHaveLength(3)
  })

  it('never reads git metadata planted in the workspace', () => {
    const plantedRemote = join(root, 'planted-remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', plantedRemote])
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
    const files = execFileSync('git', ['--git-dir', plantedRemote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' })
    expect(files).not.toContain('.git/')
    expect(files).toContain('b.txt')
  })

  it('fetches refs/heads/<branch> even when a same-named tag points to a different commit', () => {
    const tagRemote = join(root, 'tag-remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', tagRemote])
    const writer = mkdtempSync(join(root, 'tag-writer-'))
    writeFileSync(join(writer, 'version.txt'), 'v1-tagged')
    const firstPush = run('push', writer, 'v1', tagRemote)
    expect(firstPush).toMatchObject({ ok: true, status: 'pushed' })
    // Create a tag named "main" pointing to v1 while advancing refs/heads/main to v2.
    execFileSync('git', ['--git-dir', tagRemote, 'update-ref', 'refs/tags/main', firstPush.commit!])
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
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repoA])
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repoB])
    const workspace = mkdtempSync(join(root, 'switch-repo-'))
    writeFileSync(join(workspace, 'secret-from-a.txt'), 'old history secret')
    expect(run('push', workspace, 'commit 1 in A', repoA)).toMatchObject({ ok: true, status: 'pushed' })
    rmSync(join(workspace, 'secret-from-a.txt'))
    writeFileSync(join(workspace, 'app.txt'), 'clean file for B')
    expect(run('push', workspace, 'commit 2 in A', repoA)).toMatchObject({ ok: true, status: 'pushed' })

    // Switching the session to a new empty repository B must not push repo A's earlier commits.
    expect(run('push', workspace, 'initial B', repoB)).toMatchObject({ ok: true, status: 'pushed' })
    const logB = execFileSync('git', ['--git-dir', repoB, 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim()
    expect(logB).toBe('1')
    const allFilesEverInB = execFileSync('git', ['--git-dir', repoB, 'log', '--all', '--name-only', '--pretty=format:'], { encoding: 'utf8' })
    expect(allFilesEverInB).not.toContain('secret-from-a.txt')
    expect(allFilesEverInB).toContain('app.txt')
  })
})
