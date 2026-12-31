import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const bundlePath = resolve('dist/index.js')
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'capgo-mcp-telemetry-')))
const home = join(fixture, 'home')
const launch = join(fixture, 'launch')
const first = join(fixture, 'first')
const second = join(fixture, 'second')
const projectKey = 'example-project-telemetry-key'
const notifications = new EventEmitter()
const requests = []
let blockedEvents
const operationTimeoutMs = 15_000
const blockedToolResultTimeoutMs = 4_000
const withTimeout = (promise, ms = operationTimeoutMs) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('MCP operation timed out')), ms).unref()),
])
const callToolWithTelemetry = async (client, toolName, arguments_, listenerDeadlineMs = operationTimeoutMs, toolDeadlineMs = operationTimeoutMs) => {
  const eventPromise = once(notifications, toolName, { signal: AbortSignal.timeout(listenerDeadlineMs) })
  const [result, [record]] = await withTimeout(Promise.all([
    client.callTool({ name: toolName, arguments: arguments_ }),
    eventPromise,
  ]), toolDeadlineMs)
  return { result, record }
}
const server = createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request)
    body += chunk.toString()
  const payload = body ? JSON.parse(body) : undefined
  const record = { path: request.url, apikey: request.headers.capgkey, payload }
  requests.push(record)
  response.setHeader('Content-Type', 'application/json')
  if (request.url.endsWith('/private/events')) {
    if (payload.event === 'MCP Tool Invoked')
      notifications.emit(payload.tags.tool_name, record)
    if (payload.event === 'List channel')
      notifications.emit('list:' + payload.tags['app-id'], record)
    if (blockedEvents)
      await blockedEvents
    response.end('{}')
  }
  else if (request.url.endsWith('/private/cli/identity')) {
    response.end(JSON.stringify({ userId: '00000000-0000-0000-0000-000000000001' }))
  }
  else if (request.url.endsWith('/private/cli/preflight')) {
    response.end(JSON.stringify({ org_id: '00000000-0000-0000-0000-000000000002' }))
  }
  else if (request.url.includes('/channel?')) {
    response.end(JSON.stringify([{ id: 1, name: 'production', version: null }]))
  }
  else if (request.url.includes('/app/')) {
    response.end(JSON.stringify({ owner_org: '00000000-0000-0000-0000-000000000002' }))
  }
  else {
    response.end('{}')
  }
})

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  for (const directory of [home, launch, first, second])
    mkdirSync(directory, { recursive: true })
  for (const [directory, name] of [[launch, 'launch'], [first, 'first'], [second, 'second']]) {
    writeFileSync(join(directory, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.telemetry.' + name,
      webDir: 'dist',
      plugins: { CapacitorUpdater: { localApi: baseUrl + '/' + name } },
    }))
  }
  for (const directory of [first, second])
    writeFileSync(join(directory, '.capgo'), projectKey)
  writeFileSync(join(first, '.capgo_key_v2.pub'), 'example-existing-public-key')

  for (const launchKey of ['example-launch-telemetry-key', undefined]) {
    if (launchKey)
      writeFileSync(join(launch, '.capgo'), launchKey)
    else
      rmSync(join(launch, '.capgo'), { force: true })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundlePath, 'mcp'],
      cwd: launch,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CAPGO_TOKEN: '',
        CAPGO_API_HOST: '',
        CAPGO_FILES_HOST: '',
        CAPGO_DISABLE_TELEMETRY: '0',
        CAPGO_DISABLE_POSTHOG: '0',
      },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'capgo-mcp-telemetry-test', version: '0.0.0' }, { capabilities: { roots: {} } })
    client.setRequestHandler('roots/list', () => ({ roots: [{ uri: pathToFileURL(first).href }] }))
    try {
      await withTimeout(client.connect(transport))
      for (const [directory, name] of [[first, 'first'], [second, 'second'], [first, 'first']]) {
        const { result, record } = await callToolWithTelemetry(client, 'capgo_whoami', { cwd: directory })
        assert.ok(!result.isError, JSON.stringify(result))
        assert.ok(result.content[0].text.includes('using the local key'), JSON.stringify(result))
        assert.equal(record.apikey, projectKey, 'telemetry must use the selected app key, not a launch-directory key')
        assert.equal(record.path, '/' + name + '/private/events', 'telemetry must keep the selected app API host')
        assert.equal(record.payload.tags.app_id, 'com.example.telemetry.' + name, 'one key must not reuse another app context')
        assert.equal(record.payload.tags.success, true)
        assert.ok(requests.some(request => request.path === '/' + name + '/private/cli/identity' && request.apikey === projectKey))
      }
      for (const name of ['second', 'first']) {
        const { result, record } = await callToolWithTelemetry(client, 'capgo_set_project_dir', { path: '../' + name })
        assert.ok(!result.isError, JSON.stringify(result))
        assert.equal(record.apikey, projectKey)
        assert.equal(record.path, '/' + name + '/private/events')
        assert.equal(record.payload.tags.app_id, 'com.example.telemetry.' + name)
      }
      const { result: errorResult, record: errorRecord } = await callToolWithTelemetry(
        client,
        'capgo_generate_encryption_keys',
        {},
      )
      assert.equal(errorResult.isError, true)
      assert.equal(errorRecord.apikey, projectKey)
      assert.equal(errorRecord.path, '/first/private/events')
      assert.equal(errorRecord.payload.tags.app_id, 'com.example.telemetry.first')
      assert.equal(errorRecord.payload.tags.success, false)

      let releaseEvent
      blockedEvents = new Promise(resolve => { releaseEvent = resolve })
      try {
        const { result, record } = await callToolWithTelemetry(
          client,
          'capgo_whoami',
          {},
          operationTimeoutMs,
          blockedToolResultTimeoutMs,
        )
        assert.ok(!result.isError, JSON.stringify(result))
        assert.equal(record.apikey, projectKey, 'tool returns without awaiting the telemetry HTTP response')

        // Both projects must finish while the server is still withholding all event responses.
        await withTimeout(Promise.all([first, second].map(async (projectDir) => {
          const name = projectDir === first ? 'first' : 'second'
          const appId = 'com.example.telemetry.' + name
          const event = once(notifications, 'list:' + appId, { signal: AbortSignal.timeout(operationTimeoutMs) })
          const [channels, [list]] = await Promise.all([
            client.callTool({ name: 'capgo_list_channels', arguments: { appId, projectDir } }),
            event,
          ])
          assert.ok(!channels.isError, JSON.stringify(channels))
          assert.deepEqual(JSON.parse(channels.content[0].text).map(channel => channel.name), ['production'])
          assert.equal(list.path, '/' + name + '/private/events')
          assert.equal(list.apikey, projectKey)
          assert.equal(list.payload.channel, 'channel')
          assert.equal(list.payload.tracking_version, 2)
          assert.equal(list.payload.org_id, '00000000-0000-0000-0000-000000000002')
          assert.deepEqual(list.payload.tags, { 'app-id': appId })
          assert.equal(list.payload.nonPersonTags.invocation_source, 'mcp')
        })), blockedToolResultTimeoutMs)
      }
      finally {
        releaseEvent()
        blockedEvents = undefined
      }
    }
    finally {
      await client.close()
    }
  }
  console.log('✅ MCP telemetry keeps project-local credentials, app context, and API hosts across project switches and errors')
}
finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  rmSync(fixture, { recursive: true, force: true })
}
