#!/usr/bin/env node
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chdir, cwd } from 'node:process'
import { flushAnalytics, setInvocationSource, trackEvent, withMcpToolTracking } from '../src/analytics/track.ts'

console.log('🧪 Testing MCP tool tracking...\n')

const originalFetch = globalThis.fetch
const originalDisable = process.env.CAPGO_DISABLE_TELEMETRY
const originalDisablePosthog = process.env.CAPGO_DISABLE_POSTHOG
const originalToken = process.env.CAPGO_TOKEN
const originalApiHost = process.env.CAPGO_API_HOST
const originalCwd = cwd()
const tempDirs = []

function stubFetch() {
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ init, url: String(url) })
    if (String(url).endsWith('/private/config'))
      return new Response('', { status: 500 })
    return new Response('{}', { headers: { 'Content-Type': 'application/json' }, status: 200 })
  }
  return requests
}
const findEvent = requests => requests.find(r => r.url.endsWith('/private/events'))

try {
  delete process.env.CAPGO_DISABLE_TELEMETRY
  delete process.env.CAPGO_DISABLE_POSTHOG
  process.env.CAPGO_TOKEN = 'mcp-key'
  setInvocationSource('mcp')

  // success path
  let requests = stubFetch()
  const okHandler = withMcpToolTracking('capgo_list_apps', async () => ({ content: [{ type: 'text', text: 'ok' }] }))
  const okResult = await okHandler({})
  await flushAnalytics()
  assert.equal(okResult.content[0].text, 'ok', 'wrapper returns the original result')
  let body = JSON.parse(findEvent(requests).init.body)
  assert.equal(body.event, 'MCP Tool Invoked')
  assert.equal(body.channel, 'mcp')
  assert.equal(body.tags.tool_name, 'capgo_list_apps')
  assert.equal(body.tags.success, true)
  assert.equal(body.nonPersonTags.invocation_source, 'mcp')
  assert.equal(typeof body.tags.duration_ms, 'number')

  // isError result path
  requests = stubFetch()
  const errHandler = withMcpToolTracking('capgo_add_app', async () => ({ content: [{ type: 'text', text: 'bad' }], isError: true }))
  await errHandler({})
  await flushAnalytics()
  body = JSON.parse(findEvent(requests).init.body)
  assert.equal(body.tags.success, false, 'isError result => success:false')

  // thrown-error path
  requests = stubFetch()
  const throwHandler = withMcpToolTracking('capgo_upload_bundle', async () => { throw new Error('boom') })
  await assert.rejects(() => throwHandler({}), /boom/, 'wrapper rethrows')
  await flushAnalytics()
  body = JSON.parse(findEvent(requests).init.body)
  assert.equal(body.tags.success, false)

  // shouldTrack: false skips telemetry cleanly without affecting subsequent calls
  requests = stubFetch()
  const skippedHandler = withMcpToolTracking(
    'capgo_migrate_appflow',
    async () => ({ content: [{ type: 'text', text: 'preview' }] }),
    { shouldTrack: input => Boolean(input?.apply) },
  )
  await skippedHandler({ apply: false })
  await flushAnalytics()
  assert.equal(requests.length, 0, 'suppressed preview call emits zero HTTP requests')
  await skippedHandler({ apply: true })
  await flushAnalytics()
  assert.ok(findEvent(requests), 'subsequent non-suppressed call still emits telemetry')

  // unresolved static API host skips telemetry (including owner lookup) unless CAPGO_API_HOST overrides it
  const dynamicDir = mkdtempSync(join(tmpdir(), 'capgo-mcp-analytics-dyn-'))
  tempDirs.push(dynamicDir)
  writeFileSync(join(dynamicDir, 'capacitor.config.ts'), `
export default {
  appId: 'com.example.dynamic',
  plugins: {
    CapacitorUpdater: {
      localApi: process.env.CUSTOM_API,
    },
  },
};
`)
  chdir(dynamicDir)
  delete process.env.CAPGO_API_HOST
  requests = stubFetch()
  await trackEvent({
    channel: 'mcp',
    event: 'MCP Server Started',
    tags: { command_path: 'mcp', has_apikey: true },
  })
  await flushAnalytics()
  assert.equal(requests.length, 0, 'unresolved static localApi skips owner lookup and telemetry')

  // explicit CAPGO_API_HOST override restores telemetry to the chosen host
  process.env.CAPGO_API_HOST = 'http://127.0.0.1:9191'
  requests = stubFetch()
  await trackEvent({
    channel: 'mcp',
    event: 'MCP Server Started',
    tags: { command_path: 'mcp', has_apikey: true },
  })
  await flushAnalytics()
  assert.ok(
    requests.some(r => r.url === 'http://127.0.0.1:9191/private/events'),
    'explicit CAPGO_API_HOST establishes destination even when static localApi is unresolved',
  )

  console.log('✅ MCP tool tracking tests passed')
}
finally {
  chdir(originalCwd)
  globalThis.fetch = originalFetch
  setInvocationSource('cli')
  if (originalDisable === undefined)
    delete process.env.CAPGO_DISABLE_TELEMETRY
  else process.env.CAPGO_DISABLE_TELEMETRY = originalDisable
  if (originalDisablePosthog === undefined)
    delete process.env.CAPGO_DISABLE_POSTHOG
  else process.env.CAPGO_DISABLE_POSTHOG = originalDisablePosthog
  if (originalToken === undefined)
    delete process.env.CAPGO_TOKEN
  else process.env.CAPGO_TOKEN = originalToken
  if (originalApiHost === undefined)
    delete process.env.CAPGO_API_HOST
  else process.env.CAPGO_API_HOST = originalApiHost
  for (const dir of tempDirs)
    rmSync(dir, { recursive: true, force: true })
}
