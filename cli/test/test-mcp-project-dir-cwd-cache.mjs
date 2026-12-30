#!/usr/bin/env node
// The MCP server moves into the agent's project with process.chdir (withCwd). The named
// `chdir` export of `node:process` is the raw binding and does NOT clear the value that
// `process.cwd()` caches, so Capacitor's loadConfig (which reads process.cwd()) kept
// loading config from the server's spawn dir whenever the project has its own
// `typescript` (the normal case for a real app). Every config-reading tool then said
// "No capacitor config file found" / `no-capacitor-project` even with a valid projectDir.
//
// Bun does not have that cache, so the server MUST be spawned with real Node here.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

console.log('🧪 Testing MCP tools resolve config from projectDir under Node (process.cwd cache)...\n')

let pass = 0
let fail = 0
async function test(name, fn) {
  try { console.log(`\n🔍 ${name}`); await fn(); console.log(`✅ PASSED: ${name}`); pass++ }
  catch (e) { console.error(`❌ FAILED: ${name}`); console.error(`   ${e.message}`); fail++ }
}
function ok(c, msg) { if (!c) throw new Error(msg || 'expected truthy') }
const text = result => (result?.content ?? []).map(c => c.text ?? '').join('\n')

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'capgo-mcp-cwd-cache-')))
const spawnDir = join(tmp, 'spawn dir')
const repo = join(tmp, 'repo')
const typescriptEntry = createRequire(import.meta.url).resolve('typescript')

// A real app keeps its own `typescript` in node_modules, which routes loading through
// Capacitor's own loader (and its process.cwd()).
function makeApp(name, appId) {
  const dir = join(repo, name)
  mkdirSync(join(dir, 'node_modules', 'typescript'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'typescript', 'package.json'), JSON.stringify({ name: 'typescript', version: '5.9.0', main: 'index.js' }))
  writeFileSync(join(dir, 'node_modules', 'typescript', 'index.js'), `module.exports = require(${JSON.stringify(typescriptEntry)})\n`)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', dependencies: { '@capacitor/core': '^8.0.0' } }))
  writeFileSync(join(dir, 'capacitor.config.ts'), `import type { CapacitorConfig } from '@capacitor/cli'\nconst config: CapacitorConfig = { appId: '${appId}', appName: '${name}', webDir: 'dist' }\nexport default config\n`)
  return dir
}
mkdirSync(spawnDir, { recursive: true })
const first = makeApp('frontend', 'com.blaq.app')
const second = makeApp('second-app', 'com.example.second')

const bundlePath = join(process.cwd(), 'dist', 'index.js')

// capgo_doctor compares installed versions with npm `latest`, including this
// workspace's own @capgo/cli. Between a release commit and its approved npm
// publish they differ, and doctor fails as "not up to date". This test is about
// project resolution, so registry lookups return "not found" (no comparison).
const registryStub = join(tmp, 'no-npm-registry.mjs')
writeFileSync(registryStub, `import { EventEmitter } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
const realGet = https.get
https.get = (url, options, onResponse) => {
  if (!String(url).startsWith('https://registry.npmjs.org/'))
    return realGet(url, options, onResponse)
  queueMicrotask(() => onResponse({ statusCode: 404, resume() {} }))
  return new EventEmitter()
}
syncBuiltinESMExports()
`)

async function withServer(fn) {
  const transport = new StdioClientTransport({
    command: 'node',
    args: ['--import', pathToFileURL(registryStub).href, bundlePath, 'mcp'],
    cwd: spawnDir,
    env: { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'capgo-mcp-cwd-cache-test', version: '0.0.0' })
  try {
    await client.connect(transport)
    await fn(client)
  }
  finally {
    await client.close().catch(() => {})
  }
}

const call = (client, name, args = {}) => client.callTool({ name, arguments: args })

async function expectDoctor(client, args, appId) {
  const result = await call(client, 'capgo_doctor', args)
  ok(!result.isError, `capgo_doctor ${JSON.stringify(args)} failed: ${text(result)}`)
  ok(text(result).includes(`"appId": "${appId}"`), `capgo_doctor resolved the wrong project: ${text(result)}`)
}

async function expectOnboardingFindsProject(client, args) {
  const result = await call(client, 'start_capgo_live_update_onboarding', args)
  const body = text(result)
  ok(!body.includes('no-capacitor-project'), `start_capgo_live_update_onboarding reported no-capacitor-project: ${body.slice(0, 300)}`)
}

async function expectBuilderOnboardingFindsProject(client, args) {
  const result = await call(client, 'start_capgo_builder_onboarding', args)
  ok(!text(result).includes('no-capacitor-project'), `start_capgo_builder_onboarding reported no-capacitor-project: ${text(result).slice(0, 300)}`)
}

await test('capgo_doctor reads config from an explicit projectDir while the server cwd is elsewhere', async () => {
  await withServer(async (client) => {
    await expectDoctor(client, { projectDir: first }, 'com.blaq.app')
  })
})

await test('capgo_doctor honours the cwd alias', async () => {
  await withServer(async (client) => {
    await expectDoctor(client, { cwd: first }, 'com.blaq.app')
  })
})

await test('capgo_doctor and onboarding follow capgo_set_project_dir state without projectDir', async () => {
  await withServer(async (client) => {
    const set = await call(client, 'capgo_set_project_dir', { path: first })
    ok(text(set).includes('Capacitor config found'), text(set))
    await expectDoctor(client, {}, 'com.blaq.app')
    await expectOnboardingFindsProject(client, {})
    await expectBuilderOnboardingFindsProject(client, {})
  })
})

await test('start_capgo_live_update_onboarding and the builder onboarding find the project from projectDir', async () => {
  await withServer(async (client) => {
    await expectOnboardingFindsProject(client, { projectDir: first })
    await expectBuilderOnboardingFindsProject(client, { projectDir: first })
  })
})

await test('switching projectDir between calls loads each project, not the first one', async () => {
  await withServer(async (client) => {
    await expectDoctor(client, { projectDir: first }, 'com.blaq.app')
    await expectDoctor(client, { projectDir: second }, 'com.example.second')
    await expectDoctor(client, {}, 'com.example.second')
    await expectDoctor(client, { projectDir: first }, 'com.blaq.app')
  })
})

rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0)
  process.exit(1)
