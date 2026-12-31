#!/usr/bin/env node

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

console.log('🧪 Testing onboarding waitLog query + skip...\n')

const {
  buildWaitLogQuery,
  isWaitLogContinueKey,
} = await import('../src/app/wait-log-query.ts')
const { waitLog } = await import('../src/app/debug.ts')

let failures = 0

async function test(name, fn) {
  try {
    await fn()
    console.log(`✅ ${name}`)
  }
  catch (error) {
    failures += 1
    console.error(`❌ ${name}`)
    console.error(error)
  }
}

await test('does not filter stats by device id unless one was provided', () => {
  const query = buildWaitLogQuery('com.dogg.foodd.app', undefined, new Date('2026-08-13T12:00:00.000Z'))
  assert.equal(query.appId, 'com.dogg.foodd.app')
  assert.equal(query.devicesId, undefined)
  assert.equal(query.rangeStart, '2026-08-13T11:55:00.000Z')
})

await test('only uses a real device id when filtering stats', () => {
  const query = buildWaitLogQuery('com.dogg.foodd.app', 'device-123', new Date('2026-08-13T12:00:00.000Z'))
  assert.deepEqual(query.devicesId, ['device-123'])
})

await test('C continues and Ctrl+C is not treated as the continue key', () => {
  assert.equal(isWaitLogContinueKey('c'), true)
  assert.equal(isWaitLogContinueKey('C'), true)
  assert.equal(isWaitLogContinueKey('c\n'), true)
  assert.equal(isWaitLogContinueKey('c', true), false)
  assert.equal(isWaitLogContinueKey('\u0003'), false)
  assert.equal(isWaitLogContinueKey('x'), false)
})

await test('onboarding waitLog call passes orgId, not the API key, as orgId', () => {
  const commandSrc = readFileSync(new URL('../src/init/command.ts', import.meta.url), 'utf8')
  assert.match(commandSrc, /waitLog\(\s*'onboarding-v2',\s*apikey,\s*appId,\s*orgId/)
  assert.doesNotMatch(commandSrc, /waitLog\(\s*'onboarding-v2',\s*apikey,\s*appId,\s*apikey/)
})

await test('waitLog renders 100-event batch immediately without waiting on slow sendCliEvent and deduplicates telemetry per event kind', async () => {
  const baseMs = Date.parse('2026-12-30T12:00:00.000Z')
  const batch = []
  for (let i = 0; i < 40; i++) {
    batch.push({
      app_id: 'com.example.app',
      device_id: `dev-get-${i}`,
      action: 'get',
      version_id: 10,
      created_at: new Date(baseMs + i * 100).toISOString(),
    })
  }
  for (let i = 0; i < 30; i++) {
    batch.push({
      app_id: 'com.example.app',
      device_id: `dev-dl-${i}`,
      action: 'download_complete',
      version_id: 10,
      created_at: new Date(baseMs + 5000 + i * 100).toISOString(),
    })
  }
  for (let i = 0; i < 29; i++) {
    batch.push({
      app_id: 'com.example.app',
      device_id: `dev-prog-${i}`,
      action: 'download_50',
      version_id: 10,
      created_at: new Date(baseMs + 9000 + i * 100).toISOString(),
    })
  }
  batch.push({
    app_id: 'com.example.app',
    device_id: 'dev-final',
    action: 'set',
    version_id: 10,
    created_at: new Date(baseMs + 15000).toISOString(),
  })

  const sentEvents = []
  const pendingResolvers = []
  let renderedTable = ''
  let fetchedAt = 0
  let renderElapsedMs = 0

  const result = await waitLog('debug', 'fake-apikey', 'com.example.app', 'org-1', {
    fetchStats: async () => {
      fetchedAt = performance.now()
      return batch
    },
    trackEvent: async (_channel, _orgId, _apikey, event) => {
      if (event === 'Use waitlog')
        return
      sentEvents.push(event)
      // Return a slow, manually-controlled promise; if waitLog awaited it, this test would hang.
      await new Promise((resolve) => {
        pendingResolvers.push(resolve)
      })
    },
    logInfo: (message) => {
      if (!renderedTable) {
        renderElapsedMs = performance.now() - fetchedAt
        renderedTable = message
      }
    },
    spinner: { start: () => {}, stop: () => {} },
    waitForSkip: () => new Promise(() => {}),
  })

  assert.deepEqual(result, { skipped: false })
  assert.ok(renderedTable.includes('dev-get-0'), 'first event rendered')
  assert.ok(renderedTable.includes('dev-dl-29'), 'download_complete events rendered')
  assert.ok(renderedTable.includes('dev-prog-28'), 'progress events rendered')
  assert.ok(renderedTable.includes('dev-final'), 'final set event rendered')
  // Deduplicated to one telemetry call per trackingEvent kind in the batch (not 71).
  assert.deepEqual(sentEvents, ['done', 'downloaded', 'set'])
  assert.equal(pendingResolvers.length, 3, 'telemetry promises were still in-flight when waitLog returned')
  assert.ok(renderElapsedMs < 200, `100-event batch should render quickly without awaiting telemetry, took ${renderElapsedMs.toFixed(1)}ms`)

  for (const resolve of pendingResolvers)
    resolve()
})

await test('waitLog deduplicates telemetry per poll batch and swallows rejected telemetry without throwing', async () => {
  const baseMs = Date.parse('2026-12-30T12:10:00.000Z')
  let pollCount = 0
  const sentEvents = []
  const logs = []

  const result = await waitLog('debug', 'fake-apikey', 'com.example.app', 'org-1', {
    fetchStats: async () => {
      pollCount += 1
      if (pollCount === 1) {
        return [
          { app_id: 'com.example.app', device_id: 'd1', action: 'get', version_id: 1, created_at: new Date(baseMs + 100).toISOString() },
          { app_id: 'com.example.app', device_id: 'd2', action: 'get', version_id: 1, created_at: new Date(baseMs + 200).toISOString() },
          { app_id: 'com.example.app', device_id: 'd3', action: 'get', version_id: 1, created_at: new Date(baseMs + 300).toISOString() },
        ]
      }
      return [
        { app_id: 'com.example.app', device_id: 'd4', action: 'get', version_id: 1, created_at: new Date(baseMs + 400).toISOString() },
        { app_id: 'com.example.app', device_id: 'd5', action: 'get', version_id: 1, created_at: new Date(baseMs + 500).toISOString() },
        { app_id: 'com.example.app', device_id: 'd6', action: 'set', version_id: 1, created_at: new Date(baseMs + 600).toISOString() },
      ]
    },
    trackEvent: async (_channel, _orgId, _apikey, event) => {
      if (event === 'Use waitlog')
        return
      sentEvents.push(event)
      throw new Error('simulated telemetry failure')
    },
    logInfo: (message) => { logs.push(message) },
    spinner: { start: () => {}, stop: () => {} },
    sleep: async () => {},
    waitForSkip: () => new Promise(() => {}),
  })

  assert.deepEqual(result, { skipped: false })
  assert.equal(pollCount, 2)
  assert.equal(logs.length, 2)
  // Batch 1 fires 'done' once; batch 2 resets dedup and fires 'done' once + 'set' once.
  assert.deepEqual(sentEvents, ['done', 'done', 'set'])
})

if (failures > 0) {
  console.error(`\n❌ ${failures} waitLog test(s) failed`)
  process.exit(1)
}

console.log('\n✅ waitLog watches app logs and can be skipped with C')
console.log(`tested from ${fileURLToPath(import.meta.url)}`)
