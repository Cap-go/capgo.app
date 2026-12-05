import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import {
  APP_LOG_ACTION_SAMPLE_RATES,
  APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  APP_LOG_TELEMETRY_SAMPLE_RATE,
  APP_LOG_VOLUME_SAMPLE_RATE,
  appLogDeviceKept,
} from '../supabase/functions/_backend/plugin_runtime/utils/appLogSampling.ts'
import { CacheHelper, canonicalCacheHostname } from '../supabase/functions/_backend/plugin_runtime/utils/cache.ts'
import {
  SNIPPET_EDGE_ANSWER_DEFAULT_TTL_SECONDS,
  SNIPPET_EDGE_ANSWERS_TAG,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts'
import {
  chunkSnippetEdgeRecordsWithEnds,
  coalesceSnippetEdgeLogpushRecords,
  enqueueSnippetEdgeStatsFile,
  estimateSnippetEdgeRecordPoints,
  recordIndexOfLegacyGroup,
  unpackSnippetEdgeChunk,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import {
  recordUpdateEnumerationMiss,
  resetUpdateEnumerationMemoryForTests,
} from '../supabase/functions/_backend/plugin_runtime/utils/updateOracleGuard.ts'

function createMemoryCache() {
  const store = new Map<string, Response>()
  const stats = { matches: 0, puts: 0 }
  const cache = {
    async match(key: Request | string) {
      stats.matches++
      const url = typeof key === 'string' ? key : key.url
      return store.get(url)?.clone()
    },
    async put(key: Request | string, response: Response) {
      stats.puts++
      const url = typeof key === 'string' ? key : key.url
      store.set(url, response.clone())
    },
    async delete(key: Request | string) {
      const url = typeof key === 'string' ? key : key.url
      return store.delete(url)
    },
  }
  return { cache, store, stats }
}

describe('wave 4 Cloudflare cost optimizations', () => {
  const originalCaches = (globalThis as { caches?: unknown }).caches
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    resetUpdateEnumerationMemoryForTests()
  })

  afterEach(() => {
    ;(globalThis as { caches?: unknown }).caches = originalCaches
    globalThis.fetch = originalFetch
    delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES
    delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET
    vi.restoreAllMocks()
  })

  it('uses a 1-hour default snippet edge answer TTL and answers /stats at the edge', async () => {
    expect(SNIPPET_EDGE_ANSWER_DEFAULT_TTL_SECONDS).toBe(3600)

    const mem = createMemoryCache()
    ;(globalThis as { caches?: unknown }).caches = { default: mem.cache }
    const statsKey = 'https://plugin.capgo.app/__internal__/edge-v4/com.edge.app/stats/POST'
    const fill = { v: 2, e: 'stats', actions: ['ping'], ks: 0, bps: 10000, ttl: 3600, tags: SNIPPET_EDGE_ANSWERS_TAG, exp: Date.now() + 3_600_000 }
    await mem.cache.put(statsKey, new Response(JSON.stringify({ fill }), { headers: { 'X-Edge-Kind': 'answers' } }))

    const workerFetch = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
    globalThis.fetch = workerFetch as unknown as typeof fetch

    const req = new Request('https://plugin.capgo.app/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: 'com.edge.app',
        device_id: '00000000-0000-4000-8000-000000000009',
        platform: 'ios',
        version_name: '1.0.0',
        version_build: '1.0.0',
        version_os: '18.0',
        plugin_version: '8.54.2',
        action: 'ping',
        is_prod: true,
        is_emulator: false,
      }),
    })
    Object.defineProperty(req, 'cf', { value: { colo: 'AMS', asn: 12345 }, configurable: true })

    const res = await snippet.fetch(req)
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Capgo-Edge')).toBe('answer')
    expect(workerFetch).not.toHaveBeenCalled()
  })

  it('unifies custom domain Cache API keys onto the regional production plugin worker hostname', () => {
    expect(canonicalCacheHostname('updates.customer-domain.example', 'capgo_plugin-eu-prod')).toBe('plugin.eu.capgo.app')
    expect(canonicalCacheHostname('updates.customer-domain.example', 'capgo_plugin-na-prod')).toBe('plugin.na.capgo.app')
    expect(canonicalCacheHostname('updates.customer-domain.example')).toBe('updates.customer-domain.example')
    expect(canonicalCacheHostname('localhost', 'capgo_plugin-eu-prod')).toBe('localhost')
    expect(canonicalCacheHostname('plugin.preprod.capgo.app', 'capgo_plugin-eu-prod')).toBe('plugin.preprod.capgo.app')
    expect(canonicalCacheHostname('updates.customer-domain.example', 'capgo_plugin-eu-preprod')).toBe('updates.customer-domain.example')

    const helper = new CacheHelper({
      req: { url: 'https://updates.customer-domain.example/updates' },
      env: { ENV_NAME: 'capgo_plugin-eu-prod' },
    } as any)
    expect(new URL(helper.buildRequest('/.track-device-usage-cache', { app_id: 'com.example.app' }).url).hostname).toBe('plugin.eu.capgo.app')
  })

  it('skips repeated 20-slot Cache API scans for the same (ip, slot) while still enforcing bans', async () => {
    const mem = createMemoryCache()
    ;(globalThis as { caches?: unknown }).caches = { open: async () => mem.cache }
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES = '2'
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = 'wave4-secret'

    const app = new Hono()
    app.post('/updates', async (c) => {
      const body = await c.req.json<{ app_id: string }>()
      const res = await recordUpdateEnumerationMiss(c, body.app_id)
      return c.json(res, res.limited ? 429 : 200)
    })

    const headers = { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.7' }
    const first = await app.fetch(new Request('http://localhost/updates', { method: 'POST', headers, body: JSON.stringify({ app_id: 'com.onprem.one' }) }))
    expect(first.status).toBe(200)
    const matchesAfterFirst = mem.stats.matches
    const putsAfterFirst = mem.stats.puts

    // Repeat miss for the exact same on-prem app checks only limitRequest (1 match, 0 puts, 0 slot fan-out).
    const repeat = await app.fetch(new Request('http://localhost/updates', { method: 'POST', headers, body: JSON.stringify({ app_id: 'com.onprem.one' }) }))
    expect(repeat.status).toBe(200)
    expect(mem.stats.matches).toBe(matchesAfterFirst + 1)
    expect(mem.stats.puts).toBe(putsAfterFirst)

    // A second distinct app hashes to another slot, writes it, scans slots, and bans the IP.
    const second = await app.fetch(new Request('http://localhost/updates', { method: 'POST', headers, body: JSON.stringify({ app_id: 'com.onprem.two' }) }))
    expect(second.status).toBe(429)

    // Even retrying the first app now sees the IP ban immediately via limitRequest.
    const afterBan = await app.fetch(new Request('http://localhost/updates', { method: 'POST', headers, body: JSON.stringify({ app_id: 'com.onprem.one' }) }))
    expect(afterBan.status).toBe(429)
  })

  it('tightly bounds replay Analytics Engine point estimates and coalesces Logpush bursts', () => {
    expect(estimateSnippetEdgeRecordPoints({ e: 'channel_self', b: '{}' })).toBe(1)
    expect(estimateSnippetEdgeRecordPoints({ e: 'updates', b: '{}', n: 'builtin' })).toBe(1)
    expect(estimateSnippetEdgeRecordPoints({ e: 'updates', b: '{}', n: '1.2.3' })).toBe(2)
    expect(estimateSnippetEdgeRecordPoints({ e: 'updates', b: '{}', n: '1.2.3', a: 'disableAutoUpdateUnderNative' })).toBe(3)
    expect(estimateSnippetEdgeRecordPoints({
      e: 'stats',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd1', action: 'app_moved_to_foreground' }),
    })).toBe(2)
    expect(estimateSnippetEdgeRecordPoints({
      e: 'stats',
      b: JSON.stringify([
        { app_id: 'com.example.app', device_id: 'd1', action: 'app_moved_to_foreground', platform: 'ios', version_build: '1.0.0' },
        { app_id: 'com.example.app', device_id: 'd1', action: 'app_launch_ready', platform: 'ios', version_build: '1.0.0' },
        { app_id: 'com.example.app', device_id: 'd1', action: 'webview_page_loaded', platform: 'ios', version_build: '1.0.0' },
      ]),
    })).toBe(4)

    // Distinct device states in a single batch account for every MAU + DEVICE_INFO transition.
    expect(estimateSnippetEdgeRecordPoints({
      e: 'stats',
      b: JSON.stringify(Array.from({ length: 15 }, (_, index) => ({
        app_id: 'com.example.app',
        device_id: 'd1',
        action: 'app_moved_to_foreground',
        platform: 'ios',
        version_build: `1.0.${index}`,
      }))),
    })).toBe(30)

    const dev1 = '00000000-0000-4000-8000-000000000001'
    const dev2 = '00000000-0000-4000-8000-000000000002'
    const devIntervene = '00000000-0000-4000-8000-000000000003'
    const devInvalid = '00000000-0000-4000-8000-000000000004'
    const devStale = '00000000-0000-4000-8000-000000000005'
    const devStaleUp = '00000000-0000-4000-8000-000000000006'
    const baseUpdateBody = {
      app_id: 'com.example.app',
      device_id: dev1,
      version_name: '1.2.3',
      version_build: '1.0.0',
      platform: 'ios',
      defaultChannel: 'prod',
      custom_id: 'cid-1',
      plugin_version: '8.50.0',
      version_os: '18.0',
      key_id: 'k1',
      is_prod: true,
      is_emulator: false,
    }
    const repeatedNoNew = {
      e: 'updates' as const,
      n: '1.2.3',
      country: 'US',
      b: JSON.stringify(baseUpdateBody),
    }
    const changedCustomIdNoNew = {
      ...repeatedNoNew,
      b: JSON.stringify({ ...baseUpdateBody, custom_id: 'cid-2' }),
    }
    const repeatedChannel = {
      e: 'channel_self' as const,
      country: 'US',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev1, version_name: '1.2.3', version_build: '1.0.0', platform: 'ios', defaultChannel: 'prod', plugin_version: '8.50.0', is_prod: true, is_emulator: false }),
    }
    const upgradedChannel = {
      e: 'channel_self' as const,
      country: 'US',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev1, version_name: '1.2.3', version_build: '1.0.0', platform: 'ios', defaultChannel: 'prod', plugin_version: '8.51.0', is_prod: true, is_emulator: false }),
    }
    const fileFails = ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'].map(file => ({
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev1, action: 'download_manifest_file_fail', version_name: `1.3.0:${file}` }),
    }))
    const crash = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev1, action: 'app_crash', version_name: '1.2.3' }),
    }

    const coalesced = coalesceSnippetEdgeLogpushRecords([
      repeatedNoNew,
      repeatedNoNew,
      changedCustomIdNoNew,
      repeatedNoNew, // rollback back to cid-1 is preserved
      repeatedChannel,
      repeatedChannel,
      upgradedChannel,
      ...fileFails,
      crash,
      crash,
    ])
    // 3 noNew (cid-1, cid-2, rollback cid-1) + 2 channel_self (8.50.0, 8.51.0) + 3 capped file fails + 2 crashes = 10 records.
    expect(coalesced).toHaveLength(10)
    expect(coalesced.filter(r => r.e === 'updates')).toHaveLength(3)
    expect(coalesced.filter(r => r.e === 'channel_self')).toHaveLength(2)
    expect(coalesced.filter(r => r.b.includes('download_manifest_file_fail'))).toHaveLength(3)
    expect(coalesced.filter(r => r.b.includes('app_crash'))).toHaveLength(2)

    // Intervening /stats record invalidates coalescing for a later /updates record,
    // and unknown /stats actions never suppress valid /stats or /updates writes.
    const updatesInterveneA = {
      e: 'updates' as const,
      n: '1.0.0',
      b: JSON.stringify({ ...baseUpdateBody, device_id: devIntervene, version_name: '1.0.0' }),
    }
    const launchB = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: devIntervene, action: 'app_launch_ready', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios', version_os: '18.0', is_prod: true, is_emulator: false }),
    }
    expect(coalesceSnippetEdgeLogpushRecords([updatesInterveneA, launchB, updatesInterveneA])).toHaveLength(3)

    const futureAction = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev2, action: 'future_action', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios', version_os: '18.0', is_prod: true, is_emulator: false }),
    }
    const fgAfterUnknown = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: dev2, action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios', version_os: '18.0', is_prod: true, is_emulator: false }),
    }
    expect(coalesceSnippetEdgeLogpushRecords([futureAction, fgAfterUnknown])).toHaveLength(2)

    // Schema-invalid /updates payloads never populate coalescing state for subsequent valid records.
    const invalidUpdates = {
      e: 'updates' as const,
      n: '1.2.3',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: devInvalid, version_name: '1.2.3', version_build: '1.0.0' }),
    }
    const validUpdates = {
      e: 'updates' as const,
      n: '1.2.3',
      b: JSON.stringify({ ...baseUpdateBody, device_id: devInvalid }),
    }
    expect(coalesceSnippetEdgeLogpushRecords([invalidUpdates, validUpdates])).toEqual([invalidUpdates, validUpdates])

    // Non-running target-version actions (like download_complete) do not persist DEVICE_INFO,
    // so a subsequent foreground on the downloaded bundle must not be dropped as redundant.
    const downloadCompleteB = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-target', action: 'download_complete', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' }),
    }
    const fgTargetA = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-target', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios' }),
    }
    const fgTargetB = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-target', action: 'app_moved_to_foreground', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' }),
    }
    expect(coalesceSnippetEdgeLogpushRecords([fgTargetA, downloadCompleteB, fgTargetB])).toHaveLength(3)

    // Same invariant when download_complete arrives inside a /stats batch.
    const batchDownloadCompleteB = {
      e: 'stats' as const,
      b: JSON.stringify([{ app_id: 'com.example.app', device_id: 'd-target-batch', action: 'download_complete', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' }]),
    }
    const fgBatchA = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-target-batch', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios' }),
    }
    const fgBatchB = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-target-batch', action: 'app_moved_to_foreground', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' }),
    }
    expect(coalesceSnippetEdgeLogpushRecords([fgBatchA, batchDownloadCompleteB, fgBatchB])).toHaveLength(3)

    // Alternating platform case counts every DEVICE_INFO transition (case-sensitive comparison).
    expect(estimateSnippetEdgeRecordPoints({
      e: 'stats',
      b: JSON.stringify([
        { app_id: 'com.example.app', device_id: 'd-case', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios' },
        { app_id: 'com.example.app', device_id: 'd-case', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'IOS' },
        { app_id: 'com.example.app', device_id: 'd-case', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios' },
      ]),
    })).toBe(5) // 2 MAU keys (ios, IOS) + 3 DEVICE_INFO transitions (ios -> IOS -> ios)

    // Batch point estimation also ignores non-running actions for DEVICE_INFO state tracking.
    expect(estimateSnippetEdgeRecordPoints({
      e: 'stats',
      b: JSON.stringify([
        { app_id: 'com.example.app', device_id: 'd-batch-est', action: 'app_moved_to_foreground', version_name: '1.0.0', version_build: '1.0.0', platform: 'ios' },
        { app_id: 'com.example.app', device_id: 'd-batch-est', action: 'download_complete', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' },
        { app_id: 'com.example.app', device_id: 'd-batch-est', action: 'app_moved_to_foreground', version_name: '1.1.0', version_build: '1.0.0', platform: 'ios' },
      ]),
    })).toBe(4)

    // Capped 4th+ manifest-file failures must not record a new MAU key before being discarded.
    const cappedBuildAFails = ['1.js', '2.js', '3.js'].map(file => ({
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-cap-mau', action: 'download_manifest_file_fail', version_name: `1.4.0:${file}`, version_build: '1.0.0', platform: 'ios' }),
    }))
    const cappedBuildBFail = {
      e: 'stats' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-cap-mau', action: 'download_manifest_file_fail', version_name: '1.4.0:4.js', version_build: '2.0.0', platform: 'ios' }),
    }
    const builtinBuildB = {
      e: 'updates' as const,
      n: 'builtin',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: 'd-cap-mau', version_name: 'builtin', version_build: '2.0.0', platform: 'ios' }),
    }
    const afterCappedFail = coalesceSnippetEdgeLogpushRecords([...cappedBuildAFails, cappedBuildBFail, builtinBuildB])
    expect(afterCappedFail).toHaveLength(4)
    expect(afterCappedFail.at(-1)).toBe(builtinBuildB)

    // Stale (>10m) and near-cutoff (>5m) replays must not suppress newer fresh DEVICE_INFO writes.
    const nowMs = 1_700_000_000_000
    const staleChannel = { ...repeatedChannel, b: JSON.stringify({ app_id: 'com.example.app', device_id: devStale, version_name: '1.2.3', version_build: '1.0.0', platform: 'ios', is_prod: true, is_emulator: false }), t: nowMs - 11 * 60_000 }
    const freshChannel = { ...staleChannel, t: nowMs - 9 * 60_000 }
    const newerFreshChannel = { ...staleChannel, t: nowMs - 60_000 }
    const duplicateFreshChannel = { ...staleChannel, t: nowMs - 30_000 }
    expect(coalesceSnippetEdgeLogpushRecords([staleChannel, freshChannel, newerFreshChannel, duplicateFreshChannel], nowMs)).toEqual([
      staleChannel,
      freshChannel,
      newerFreshChannel,
    ])

    const staleNoNew = { e: 'updates' as const, n: '1.2.3', b: JSON.stringify({ ...baseUpdateBody, device_id: devStaleUp }), t: nowMs - 11 * 60_000 }
    const freshNoNew = { ...staleNoNew, t: nowMs - 9 * 60_000 }
    expect(coalesceSnippetEdgeLogpushRecords([staleNoNew, freshNoNew], nowMs)).toEqual([staleNoNew, freshNoNew])

    // Legacy group checkpoints preserve the historical 4-points-per-event chunk boundaries.
    const legacyChannelRecords = Array.from({ length: 1200 }, (_, index) => ({
      e: 'channel_self' as const,
      b: JSON.stringify({ app_id: 'com.example.app', device_id: `dev-${String(index).padStart(4, '0')}`, pad: 'x'.repeat(160) }),
    }))
    // With 245-byte records, 50-record chunks are ~12.5 KB -> 19 chunks fit in 240 KB = 950 records in group 1.
    const legacyOffset = recordIndexOfLegacyGroup(legacyChannelRecords, 1)
    expect(legacyOffset).toBeGreaterThan(800)
    expect(legacyOffset % 50).toBe(0)

    // chunkSnippetEdgeRecordsWithEnds keeps `ends` in original uncoalesced record coordinates.
    const { chunks, ends } = chunkSnippetEdgeRecordsWithEnds(
      [repeatedNoNew, repeatedNoNew, changedCustomIdNoNew],
      100_000,
      record => record !== repeatedNoNew,
    )
    expect(chunks).toHaveLength(1)
    expect(ends).toEqual([3])
  })

  it('preserves pre-deploy uncoalesced fromRecord resume offsets when enqueueing a Logpush file', async () => {
    const duplicate = {
      e: 'updates' as const,
      n: '1.2.3',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: '00000000-0000-4000-8000-000000000011', version_name: '1.2.3', version_build: '1.0.0', platform: 'ios', plugin_version: '8.50.0', is_prod: true, is_emulator: false }),
    }
    const tail = {
      e: 'updates' as const,
      n: '1.2.3',
      b: JSON.stringify({ app_id: 'com.example.app', device_id: '00000000-0000-4000-8000-000000000012', version_name: '1.2.3', version_build: '1.0.0', platform: 'ios', plugin_version: '8.50.0', is_prod: true, is_emulator: false }),
    }
    const toLine = (record: typeof duplicate) => JSON.stringify({
      ResponseHeaders: {
        'x-capgo-edge-stat': Buffer.from(JSON.stringify(record)).toString('base64url'),
      },
    })
    // 4 identical records followed by 1 distinct record at uncoalesced index 4.
    const payload = [duplicate, duplicate, duplicate, duplicate, tail].map(toLine).join('\n')
    const sent: Uint8Array[][] = []
    const env = {
      SNIPPET_EDGE_STATS_LOGS: {
        get: async (key: string) => key === '20261205/file.log' ? { body: new Response(payload).body } : null,
        put: vi.fn(async () => undefined),
        delete: vi.fn(async () => undefined),
      },
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch: vi.fn(async (batch: Array<{ body: { snippetEdgeStatsPacked: Uint8Array[] } }>) => {
          for (const item of batch)
            sent.push(item.body.snippetEdgeStatsPacked)
        }),
        send: vi.fn(async () => undefined),
      },
    }

    // Resuming from uncoalesced offset 4 must still emit `tail` (not skip it after shrinking the prefix).
    const res = await enqueueSnippetEdgeStatsFile(env as any, '20261205/file.log', { fromRecord: 4 })
    expect(res.records).toBe(5)
    expect(res.chunks).toBe(1)
    expect(sent).toHaveLength(1)
    const unpacked = await unpackSnippetEdgeChunk(sent[0]![0]!)
    expect(unpacked).toHaveLength(1)
    expect(JSON.parse(unpacked[0]!.b).device_id).toBe('00000000-0000-4000-8000-000000000012')
  })

  it('samples additional high-volume diagnostic actions while keeping live-update and crash metrics unsampled', () => {
    expect(APP_LOG_ACTION_SAMPLE_RATES.needPlanUpgrade).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
    expect(APP_LOG_ACTION_SAMPLE_RATES.webview_security_policy_violation).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
    expect(APP_LOG_ACTION_SAMPLE_RATES.app_memory_warning).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
    expect(APP_LOG_ACTION_SAMPLE_RATES.update_check_error).toBe(APP_LOG_TELEMETRY_SAMPLE_RATE)
    expect(APP_LOG_ACTION_SAMPLE_RATES.NoChannelOrOverride).toBe(APP_LOG_TELEMETRY_SAMPLE_RATE)
    expect(APP_LOG_ACTION_SAMPLE_RATES.webview_unhandled_rejection).toBe(APP_LOG_VOLUME_SAMPLE_RATE)

    for (const action of ['get', 'set', 'set_next', 'reset', 'uninstall', 'download_0', 'download_complete', 'download_manifest_start', 'download_manifest_complete', 'download_zip_start', 'download_zip_complete', 'download_fail', 'set_fail', 'update_fail', 'app_crash', 'app_crash_native', 'app_anr', 'app_launch_timeout', 'app_initialization_failure', 'customIdBlocked'])
      expect((APP_LOG_ACTION_SAMPLE_RATES as Record<string, number>)[action]).toBeUndefined()

    for (let i = 0; i < 500; i++) {
      const id = `device-wave4-${i}`
      if (appLogDeviceKept(id, APP_LOG_HIGH_VOLUME_SAMPLE_RATE))
        expect(appLogDeviceKept(id, APP_LOG_TELEMETRY_SAMPLE_RATE)).toBe(true)
      if (appLogDeviceKept(id, APP_LOG_TELEMETRY_SAMPLE_RATE))
        expect(appLogDeviceKept(id, APP_LOG_VOLUME_SAMPLE_RATE)).toBe(true)
    }
  })
})
