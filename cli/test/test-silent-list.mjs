import assert from 'node:assert/strict'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { mock, spyOn } from 'bun:test'
import { log } from '@clack/prompts'

// Standalone Bun process. Exercise the real SDK, CLI handlers and MCP queue offline.
process.env.CAPGO_DISABLE_TELEMETRY = '1'
const options = { apikey: 'test-key', apiHost: 'https://api.example.invalid' }
const orgId = 'test-org'
const member = { uid: '0', email: 'member@example.com', role: 'admin', is_tmp: false }
let members = [member]
let latest = null
let registryMs = 0
let apiMs = 0
let dropApi = false
let probes = 0
let reads = 0
const permissions = []
mock.module('../src/utils/latest-version.ts', () => ({
  async getLatestVersion() {
    probes++
    if (registryMs)
      await delay(registryMs)
    return latest // null models a dropped connection, as in getLatestVersion
  },
}))

globalThis.fetch = async (input, init) => {
  const { pathname, hostname } = new URL(input)
  switch (pathname) {
    case '/private/config':
      return Response.json(hostname === 'old.example.invalid' ? { minCliVersion: '9999.0.0' } : {})
    case '/private/cli/preflight':
      permissions.push(JSON.parse(init.body).permission)
      return Response.json({})
    case '/organization':
      return Response.json({ name: 'Example' })
    case '/private/cli/members/2fa-status':
      return Response.json([])
    case '/organization/members':
      reads++
      if (apiMs)
        await delay(apiMs)
      if (dropApi)
        throw new Error('member request dropped')
      return Response.json(members)
    case '/private/cli/identity':
      return Response.json({ userId: 'test-user' })
    case '/private/cli/organizations':
      return Response.json([{ gid: orgId, name: 'Example', role: 'admin' }])
    case '/app':
      return Response.json([{ app_id: 'com.example.test', created_at: '2026-01-01' }])
    default:
      throw new Error(`Unexpected request: ${pathname}`)
  }
}

const { CapgoSDK } = await import('../src/sdk.ts')
const { createProjectDirQueue } = await import('../src/mcp/project-dir.ts')
const { listMembers } = await import('../src/organization/members.ts')
const { listOrganizations } = await import('../src/organization/list.ts')
const { listApp } = await import('../src/app/list.ts')
const info = spyOn(log, 'info').mockImplementation(() => {})
const sdk = new CapgoSDK(options)
const queue = createProjectDirQueue()
const list = () => sdk.listOrganizationMembers(orgId)

async function batch() {
  const results = await Promise.all(Array.from({ length: 12 }, () => queue(list)))
  for (const result of results) {
    assert.equal(result.success, true, result.error)
    assert.equal(result.data.length, members.length)
  }
}

if (process.argv.includes('--benchmark')) {
  await batch() // warm imports, config and queue
  probes = reads = 0
  let release
  latest = new Promise((resolve) => { release = resolve })
  const pending = batch()
  await delay(50)
  console.log(JSON.stringify({ stalledAt50ms: { probes, reads } }))
  release(null)
  await pending
  latest = null
  for (const [registry, api, size] of [[50, 0, 1], [50, 2, 1], [50, 0, 1000], [0, 0, 1]]) {
    registryMs = registry
    apiMs = api
    members = Array.from({ length: size }, (_, i) => ({ ...member, uid: String(i) }))
    const samples = []
    for (let i = 0; i < 5; i++) {
      probes = reads = 0
      const start = performance.now()
      await batch()
      samples.push(Number((performance.now() - start).toFixed(2)))
    }
    console.log(JSON.stringify({ registry, api, size, probes, reads, samples }))
  }
  process.exit(0)
}

registryMs = 10
apiMs = 1
await batch()
assert.equal(reads, 12)
assert.deepEqual(permissions, Array(12).fill('org.read_members'))
assert.equal((await sdk.listOrganizations()).data[0].id, orgId)
assert.equal((await sdk.listApps()).data[0].appId, 'com.example.test')
assert.equal(probes, 0)

dropApi = true
assert.match((await queue(list)).error, /member request dropped/)
dropApi = false
members = Array.from({ length: 2000 }, (_, i) => ({ ...member, uid: String(i) }))
assert.equal((await queue(list)).data.at(-1).uid, '1999')
const old = new CapgoSDK({ ...options, apiHost: 'https://old.example.invalid' })
const error = spyOn(log, 'error').mockImplementation(() => {})
assert.match((await old.listApps()).error, /requires @capgo\/cli@9999\.0\.0/)
error.mockRestore()
assert.equal(probes, 0)

info.mockRestore()
members = [member]
latest = '9999.0.0'
registryMs = 0
const warning = /Update available for @capgo\/cli: .*9999\.0\.0/
const stdout = process.stdout.write
const stderr = process.stderr.write
try {
  let out = ''
  let err = ''
  process.stdout.write = (chunk) => { out += chunk; return true }
  process.stderr.write = (chunk) => { err += chunk; return true }
  for (const run of [() => listMembers(orgId, options), () => listOrganizations(options), () => listApp(options)]) {
    out = err = ''
    await run()
    assert.match(out + err, warning)
  }
  out = err = ''
  await listApp({ ...options, outputText: true })
  assert.match(err, warning)
  assert.doesNotMatch(out, warning)
  assert.match(out, /Name,id,Created/)
  assert.equal(probes, 4)

  latest = null
  registryMs = 10
  out = err = ''
  await listMembers(orgId, options)
  assert.equal(probes, 5)
  assert.doesNotMatch(out + err, warning)
  assert.match(out, /member@example\.com/)
}
finally {
  process.stdout.write = stdout
  process.stderr.write = stderr
}
console.log('Silent SDK lists and CLI update warnings passed')
