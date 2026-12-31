#!/usr/bin/env node

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as appList from '../src/app/list.ts'
import { chinaApiHost, defaultApiHost, findSavedKey } from '../src/utils.ts'

const apps = [
  { app_id: 'com.example.alpha', created_at: '2026-08-20T12:00:00.000Z', name: 'Alpha, "Beta"' },
  { app_id: 'com.example.older', created_at: '2026-08-19T12:00:00.000Z', name: 'Older' },
]

assert.equal(appList.getAppListPath(0), 'app?page=0')
assert.equal(
  appList.getAppListPath(2, 'org id/with?reserved=characters'),
  'app?page=2&org_id=org+id%2Fwith%3Freserved%3Dcharacters',
)

const customHost = 'https://api.example.invalid'
const filterByOrgId = 'org id/with?reserved=characters&limit=1'
const key = 'app-list-test-key'
const rows = Array.from({ length: 2050 }, (_, i) => ({
  app_id: `com.example.app${i}`,
  created_at: new Date(i * 1000).toISOString(),
  owner_org: filterByOrgId,
  icon_url: `https://example.invalid/icon/${i}`,
}))
const originalFetch = globalThis.fetch
try {
  for (const { apiHost, cloud, fixed, cap } of [
    { apiHost: defaultApiHost, cloud: true },
    { apiHost: chinaApiHost, cloud: true },
    { apiHost: defaultApiHost, cloud: true, fixed: true },
    { apiHost: customHost, cap: 100 },
    { apiHost: 'http://127.0.0.1:8787/functions/v1', cap: 500 },
  ]) {
    for (const count of [0, 49, 50, 51, 100, 975, 1000, 1050, 2000, 2050]) {
      const source = rows.slice(0, count)
      const pageSize = cloud && !fixed && count !== 50 ? 1000 : 50
      let calls = 0
      globalThis.fetch = async (input, init) => {
        const url = new URL(input)
        const page = calls++
        assert.equal(url.origin + url.pathname, `${apiHost}/app`)
        assert.equal(url.searchParams.get('page'), String(page))
        assert.deepEqual(url.searchParams.getAll('org_id'), [filterByOrgId])
        assert.deepEqual(url.searchParams.getAll('limit'), cloud && (page === 0 || pageSize === 1000) ? ['1000'] : [])
        assert.equal(init.method, 'GET')
        assert.equal(new Headers(init.headers).get('authorization'), key)
        assert.equal(new Headers(init.headers).get('capgkey'), key)
        const size = fixed ? 50 : Number(url.searchParams.get('limit') ?? 50)
        const offset = page * size
        return Response.json(source.slice(offset, offset + Math.min(size, cap ?? size)))
      }
      const result = await appList.getActiveApps(key, true, { apiHost, filterByOrgId })
      assert.deepEqual(result, source.toReversed())
      assert.equal(calls, Math.floor(count / pageSize) + 1)
    }

    for (const status of [401, 403, 500]) {
      globalThis.fetch = async () => Response.json({}, { status })
      await assert.rejects(appList.getActiveApps(key, true, { apiHost }), new RegExp(`Apps not found: .*status ${status}`))
    }

    for (const truncated of [false, true]) {
      let calls = 0
      globalThis.fetch = async () => {
        if (++calls === 1)
          return Response.json(rows.slice(0, cloud && !fixed ? 1000 : 50))
        await new Promise(resolve => setTimeout(resolve, 5))
        if (truncated)
          return new Response('[{', { headers: { 'Content-Type': 'application/json' } })
        throw new Error('connection dropped')
      }
      await assert.rejects(appList.getActiveApps(key, true, { apiHost }), truncated ? /Invalid app list response/ : /connection dropped/)
      assert.equal(calls, 2, 'never return partial results on a failed second page')
    }
  }
}
finally {
  globalThis.fetch = originalFetch
}

const csv = appList.formatAppsCsv(apps)
assert.match(csv, /^Name,id,Created\n/)
assert.match(csv, /"Alpha, ""Beta""",com\.example\.alpha,/)
assert.ok(csv.indexOf('Older') < csv.indexOf('Alpha'), 'preserves the existing oldest-first display order')

const formulaCsv = appList.formatAppsCsv([
  { app_id: 'com.example.formula', created_at: '2026-08-20T12:00:00.000Z', name: '=HYPERLINK("https://example.com")' },
])
assert.match(formulaCsv, /"'=HYPERLINK\(""https:\/\/example\.com""\)",com\.example\.formula,/)

const output = appList.formatAppListText(apps)
assert.match(output, /^Getting active bundle in Capgo\n\nActive app in Capgo: 2\n\nApps \(CSV\)\n/)
assert.match(output, /\n\nDone ✅$/)
assert.doesNotMatch(output, /[◇◆│┌└]/)

const originalToken = process.env.CAPGO_TOKEN
try {
  process.env.CAPGO_TOKEN = 'test-output-text-token'
  const messages = []
  assert.equal(findSavedKey(false, message => messages.push(message)), 'test-output-text-token')
  assert.deepEqual(messages, ['Use CAPGO_TOKEN environment variable'])
}
finally {
  if (originalToken === undefined)
    delete process.env.CAPGO_TOKEN
  else
    process.env.CAPGO_TOKEN = originalToken
}

const keyFixture = mkdtempSync(join(tmpdir(), 'capgo-app-list-key-'))
const projectFixture = join(keyFixture, 'project')
try {
  mkdirSync(projectFixture)
  writeFileSync(join(keyFixture, '.capgo'), '')
  writeFileSync(join(projectFixture, '.capgo'), 'local-output-text-token')
  const childEnv = { ...process.env, HOME: keyFixture, USERPROFILE: keyFixture }
  delete childEnv.CAPGO_TOKEN
  const utilsUrl = new URL('../src/utils.ts', import.meta.url).href
  const child = spawnSync(process.execPath, ['--eval', `
    import { writeFileSync } from 'node:fs'
    import { findSavedKey } from ${JSON.stringify(utilsUrl)}
    const messages = []
    const key = findSavedKey(false, message => messages.push(message))
    const localMessages = [...messages]
    writeFileSync('.capgo', '')
    messages.length = 0
    let emptyError = ''
    try { findSavedKey(false, message => messages.push(message)) }
    catch (error) { emptyError = error.message }
    process.stdout.write('CAPGO_TEST_RESULT=' + JSON.stringify({ key, localMessages, messages, emptyError }))
  `], { cwd: projectFixture, encoding: 'utf8', env: childEnv })
  assert.equal(child.status, 0, child.stderr)
  const marker = 'CAPGO_TEST_RESULT='
  const result = JSON.parse(child.stdout.slice(child.stdout.lastIndexOf(marker) + marker.length))
  assert.equal(result.key, 'local-output-text-token')
  assert.deepEqual(result.localMessages, ['Use local API key .capgo'])
  assert.deepEqual(result.messages, [], 'does not announce an empty API-key file')
  assert.match(result.emptyError, /No Capgo API key found/)
}
finally {
  rmSync(keyFixture, { recursive: true, force: true })
}

const builtCli = new URL('../dist/index.js', import.meta.url)
const cliSource = new URL('../src/index.ts', import.meta.url)
assert.equal(existsSync(builtCli), true, 'Run `bun run build` before this test')
assert.ok(statSync(builtCli).mtimeMs >= statSync(cliSource).mtimeMs, 'Run `bun run build` before this test; dist/index.js is stale')

const help = spawnSync(process.execPath, [builtCli.pathname, 'app', 'list', '--help'], { encoding: 'utf8' })
assert.equal(help.status, 0, help.stderr)
assert.match(help.stdout, /--output-text\b/)
assert.match(help.stdout, /--filter-by-org-id <orgId>/)

const unrelatedHelp = spawnSync(process.execPath, [builtCli.pathname, 'bundle', 'delete', '--help'], { encoding: 'utf8' })
assert.equal(unrelatedHelp.status, 0, unrelatedHelp.stderr)
assert.doesNotMatch(unrelatedHelp.stdout, /--output-text\b/)

console.log('✅ App list output and organization filter checks passed')
