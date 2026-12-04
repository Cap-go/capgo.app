import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { TERMINAL_WORKSPACE_ROOT } from '../cloudflare_workers/terminal/lib/constants.ts'
import { buildGitSyncScript, gitSyncEnv, parseGitSyncRequest, scrubGitOutput, summarizeGitSync } from '../cloudflare_workers/terminal/lib/git_sync.ts'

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
      expect(script).toContain('rm -f .git/config')
    }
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
    expect(summarizeGitSync('pull', 1, 'CAPGO_GIT_MERGE_CONFLICT', TOKEN)).toMatchObject({ ok: false, status: 'merge_conflict' })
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

  function run(action: 'push' | 'pull', workspace: string, message?: string, repository = remote) {
    const env = { ...process.env, ...gitSyncEnv({ action, repository: 'octo/app', branch: 'main', token: TOKEN, message }), CAPGO_GIT_REPOSITORY_URL: repository }
    const script = buildGitSyncScript(action).replace(`cd ${TERMINAL_WORKSPACE_ROOT}`, `cd '${workspace}'`)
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
    expect(readFileSync(join(first, '.gitignore'), 'utf8')).toContain('node_modules/')

    const second = mkdtempSync(join(root, 'second-'))
    const pulled = run('pull', second)
    expect(pulled).toMatchObject({ ok: true, status: 'pulled', commit: pushed.commit })
    expect(readFileSync(join(second, 'index.html'), 'utf8')).toBe('<h1>v1</h1>')
    const files = execFileSync('git', ['-C', second, 'ls-files'], { encoding: 'utf8' })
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

  it('ignores hooks and config keys written in the workspace', () => {
    const hooksRemote = join(root, 'hooks-remote.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', hooksRemote])
    const workspace = mkdtempSync(join(root, 'hooks-'))
    writeFileSync(join(workspace, 'a.txt'), 'a')
    expect(run('push', workspace, 'a', hooksRemote)).toMatchObject({ ok: true })
    const marker = join(root, 'hook-ran')
    writeFileSync(join(workspace, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 })
    execFileSync('git', ['-C', workspace, 'config', 'core.fsmonitor', `touch '${marker}' #`])
    writeFileSync(join(workspace, 'b.txt'), 'b')
    expect(run('push', workspace, 'b', hooksRemote)).toMatchObject({ ok: true })
    expect(spawnSync('test', ['-e', marker]).status).not.toBe(0)
    expect(readFileSync(join(workspace, '.git/config'), 'utf8')).not.toContain('fsmonitor')
  })
})
