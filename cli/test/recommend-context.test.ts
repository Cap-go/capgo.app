import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, expect, test } from 'bun:test'
import { boundContext, collectReleaseContext } from '../src/bundle/recommend-context'

const directories: string[] = []
afterEach(() => directories.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })))
test('collects real git changes since a tag without source or authors', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'capgo-recommend-'))
  directories.push(cwd)
  const git = (...args: string[]) => execFileSync('git', args, { cwd })
  git('init', '-q')
  git('config', 'user.email', 'fixture@example.com')
  git('config', 'user.name', 'Fixture')
  writeFileSync(join(cwd, 'app.txt'), 'private source\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  git('tag', '1.0.0')
  writeFileSync(join(cwd, 'app.txt'), 'private source\nchanged\n')
  git('commit', '-qam', 'fix: correct rendering')
  writeFileSync(join(cwd, 'app.txt'), 'private source\npending\n')
  writeFileSync(join(cwd, '.env'), 'SECRET=never-upload')
  const context = await collectReleaseContext({}, cwd)
  expect(context.commits).toContain('fix: correct rendering')
  expect(context.changes).toContain('app.txt')
  expect(context.tags).toContain('1.0.0')
  expect(JSON.stringify(context)).not.toMatch(/private source|fixture@example|never-upload/)
  expect(context.truncated).toBe(false)
  await expect(collectReleaseContext({ since: '--help' }, cwd)).rejects.toThrow()
})
test('bounds and redacts submitted context', () => {
  const context = boundContext('local', `author@example.com ghp_fakeSecret ${'a'.repeat(16001)}`, '', '')
  expect(context.commits.length).toBe(16000)
  expect(context.commits).not.toContain('author@example.com')
  expect(context.commits).not.toContain('ghp_fakeSecret')
  expect(context.truncated).toBe(true)
})
test('requires explicit bounded GitHub comparison refs', async () => {
  await expect(collectReleaseContext({ repo: 'example/app' })).rejects.toThrow('requires')
})

async function githubContext(compare: string, tags: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'capgo-recommend-'))
  directories.push(cwd)
  writeFileSync(join(cwd, 'gh'), `#!/bin/sh
wait_for() {
  for i in 1 2 3 4 5 6 7 8 9 10; do
    [ -f "$1" ] && return
    sleep 0.1
  done
  exit 3
}
case "$2" in
  repos/example/app/compare/v1...feature%2Ftest) ${compare} ;;
  repos/example/app/tags?per_page=50) ${tags} ;;
  *) exit 2 ;;
esac
`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${cwd}:${path}`
  try {
    return await collectReleaseContext({ repo: 'example/app', since: 'v1', ref: 'feature/test' }, cwd)
  }
  finally {
    process.env.PATH = path
  }
}

const validComparison = `echo '{"total_commits":1,"commits":[{"commit":{"message":"fix: ghp_fixture"}}],"files":[]}'`
test.skipIf(process.platform === 'win32')('GitHub comparison and tags run together and retain redaction', async () => {
  const context = await githubContext(
    `touch comparing; wait_for tagging; ${validComparison}`,
    `touch tagging; wait_for comparing; echo '[{"name":"v1"}]'`,
  )
  expect(context).toEqual({ source: 'github', commits: 'fix: [secret]', changes: '', tags: 'v1', truncated: false })
})

test.skipIf(process.platform === 'win32')('GitHub preserves comparison diagnostics and observes early tag errors', async () => {
  const failedTags = 'echo tags-failed >&2; exit 1'
  await expect(githubContext(`sleep 0.1; ${validComparison}`, failedTags)).rejects.toThrow('tags-failed')
  await expect(githubContext('sleep 0.1; echo compare-failed >&2; exit 1', failedTags)).rejects.toThrow('compare-failed')
  await expect(githubContext('wait_for tagging; echo {}', "trap '' TERM; touch tagging; exec sleep 20")).rejects.toThrow('incomplete comparison data')
  await expect(githubContext('echo broken', 'exec sleep 20')).rejects.toThrow(SyntaxError)
})
