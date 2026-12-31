import { Buffer } from 'node:buffer'
import { gzipSync } from 'node:zlib'
import { Hono } from 'hono/tiny'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SNIPPET_EDGE_ANSWERS_TAG as SETTER_PURGE_TAG } from '../scripts/set-updates-edge-cache.ts'

import { PROVIDER_INFRA_ASNS } from '../backend/functions/_backend/plugin_runtime/utils/providerAsns.ts'
import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../backend/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'
import { markPluginStateServed } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import { simpleError } from '../backend/functions/_backend/plugin_runtime/utils/hono.ts'
import { onError } from '../backend/functions/_backend/plugin_runtime/utils/on_error.ts'
import { isStaleSnippetEdgeReplay, markSnippetEdgeReplay, setSnippetBlockedFill, setSnippetBuiltinFill, setSnippetChannelSelfFill, setSnippetInvalidVersionHint, setSnippetIpLimitHeader, setSnippetOfferFill, setSnippetStatsFill, setSnippetUpdatesFill, SNIPPET_EDGE_ANSWERS_TAG, SNIPPET_EDGE_MAX_EXCLUDED_DEVICES, SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES, snippetDeviceHash, SNIPPET_EDGE_FILL_HEADER, SNIPPET_EDGE_INVALID_HEADER, SNIPPET_EDGE_IP_LIMIT_HEADER, SNIPPET_EDGE_STATS_ACTIONS } from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '../backend/functions/_backend/plugin_runtime/utils/deviceDataCollection.ts'
import { buildReplayRequest, chunkSnippetEdgeRecords, chunkSnippetEdgeRecordsWithEnds, coalesceSnippetEdgeLogpushRecords, consumeSnippetEdgeStatsMessage, decodeSnippetEdgeStat, estimateSnippetEdgeRecordPoints, getR2NotificationObjectKey, groupForSendBatch, groupPackedChunks, groupPackedForSendBatch, handleSnippetEdgeStatsMessage, isSnippetEdgeFileResumeMessage, isSnippetEdgeGzipChunkMessage, isSnippetEdgePackedReplayMessage, isSnippetEdgeReplayMessage, packSnippetEdgeChunk, parseLogpushLine, readLogpushRecords, recordIndexOfLegacyGroup, recordSize, replaySnippetEdgeRecords, SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY, SnippetEdgeCorruptChunkError, unpackSnippetEdgeChunk } from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { createPluginStateDatabase, PluginStateSession } from '../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { pluginStateImmutableKey, type PluginStateAppDoc } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'

(globalThis as any).EdgeRuntime = undefined

const runtimeKeyOverride = vi.hoisted(() => ({ current: null as string | null }))
vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    getRuntimeKey: () => runtimeKeyOverride.current ?? actual.getRuntimeKey(),
  }
})

const createStatsMau = vi.fn(() => Promise.resolve())
const createStatsVersion = vi.fn(() => Promise.resolve())
const sendStatsAndDevice = vi.fn(() => Promise.resolve())

vi.mock('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsBandwidth: vi.fn(() => Promise.resolve()),
  createStatsMau,
  createStatsVersion,
  onPremStats: vi.fn(),
  sendStatsAndDevice,
}))

const getBundleUrlMock = vi.fn(async (..._args: any[]): Promise<string | null> => 'https://cdn.example.com/bundles/2.0.0.zip')
const getManifestUrlMock = vi.fn((..._args: any[]): Array<{ file_name: string | null, file_hash: string | null, download_url: string | null }> => [
  { file_name: 'index.html', file_hash: 'abc123', download_url: 'https://cdn.example.com/files/index.html' },
])

vi.mock('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: getBundleUrlMock,
  getManifestUrl: getManifestUrlMock,
  servingDownloadGrant: vi.fn(async () => null),
}))

const getAppOwnerWithEdgeCache = vi.fn(async () => ({ value: { owner_org: 'org-1', allow_device_custom_id: false } as any, hit: true }))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginEdgeCacheReads.ts', () => ({
  getAppOwnerWithEdgeCache,
  getAppVersionWithEdgeCache: vi.fn(),
  getChannelByNameWithEdgeCache: vi.fn(),
  getCompatibleChannelsWithEdgeCache: vi.fn(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn((error: unknown) => error),
}))

const ANSWER = { versionName: '1.2.3', keyId: null, planValidUntil: null }
const STATS_FILL = { planValidUntil: null }
const ENABLED_ENV = { SNIPPET_EDGE_ANSWER: 'on', CF_CACHE_PURGE_TOKEN: 'token' }

function encodeStat(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

const ENV_KEYS = ['PLUGIN_STATE_KV', 'PLUGIN_STATE_KV_AUTHORITATIVE', 'SNIPPET_EDGE_ANSWER', 'SNIPPET_EDGE_OFFER_ANSWER', 'SNIPPET_EDGE_CHANNEL_SELF', 'SNIPPET_EDGE_ANSWER_TTL_SECONDS', 'CF_CACHE_PURGE_TOKEN', 'CF_ANALYTICS_TOKEN', 'UPDATES_CACHE_LOCAL_PURGE_URL', 'LIMITED_APPS']

// Outside workerd, getEnv reads process.env.
async function fillFrom(env: Record<string, string>, handler: (c: any) => unknown) {
  for (const key of ENV_KEYS)
    vi.stubEnv(key, env[key] ?? '')
  try {
    const app = new Hono()
    app.get('/', async (c) => {
      await handler(c)
      return c.json({ ok: true })
    })
    // The PLUGIN_STATE binding: pluginStateShareBps reports the KV share.
    const response = await app.request('/', undefined, { PLUGIN_STATE: {} })
    return response.headers
  }
  finally {
    vi.unstubAllEnvs()
  }
}

function readFill(headers: Headers) {
  const value = headers.get(SNIPPET_EDGE_FILL_HEADER)
  return value ? JSON.parse(decodeURIComponent(value)) : null
}

describe('snippet edge answer fills', () => {
  it('describe the up-to-date answer with both purge tags and the global one', async () => {
    const headers = await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', { ...ANSWER, versionName: 'v1 é' }, { blockProviderInfraRequests: false, legacyChannelSelfStore: true }))
    // No owner org: the device can read the stat header the snippet builds from the fill.
    expect(readFill(headers)).toEqual({
      v: 2,
      bps: 10000,
      ttl: 3600,
      ks: 0,
      tags: 'capgo-updates-com.edge.app,capgo-updates-com.edge.app:versions,capgo-snippet-edge-answers',
      e: 'updates',
      n: 'v1 é',
      k: null,
      cs: true,
    })
    expect(SETTER_PURGE_TAG).toBe(SNIPPET_EDGE_ANSWERS_TAG)
  })

  it('describe an already-on-builtin answer as a v5 fill with the channel switches', async () => {
    const rule = { prod: true, dev: false, device: true, emulator: false }
    const builtin = { ...ANSWER, versionName: 'builtin' }
    const fill = readFill(await fillFrom(ENABLED_ENV, c => setSnippetBuiltinFill(c, 'com.edge.app', builtin, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule })))
    expect(fill).toEqual({
      v: 5,
      bps: 10000,
      ttl: 3600,
      ks: 0,
      tags: 'capgo-updates-com.edge.app,capgo-updates-com.edge.app:versions,capgo-snippet-edge-answers',
      e: 'updates',
      n: 'builtin',
      k: null,
      cs: false,
      b: rule,
    })
    // Provider networks ride along; v5 already keeps older snippets away.
    const blocked = readFill(await fillFrom(ENABLED_ENV, c => setSnippetBuiltinFill(c, 'com.edge.app', builtin, { blockProviderInfraRequests: true, legacyChannelSelfStore: false, rule })))
    expect(blocked).toMatchObject({ v: 5, pa: PROVIDER_INFRA_ASNS })
    // Same switch and app checks as the up-to-date fill.
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_ANSWER: 'off' }, c => setSnippetBuiltinFill(c, 'com.edge.app', builtin, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule })))).toBeNull()
  })

  it('list the overridden devices of an app with a few overrides, for at most 60 seconds', async () => {
    const excludedDevices = ['00000000-0000-4000-8000-0000000000AA', '00000000-0000-4000-8000-0000000000bb', '00000000-0000-4000-8000-0000000000aa']
    const fill = readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: true, legacyChannelSelfStore: false, excludedDevices })))
    // Lowercased and deduplicated: the snippet hashes the lowercased device id.
    expect(fill).toMatchObject({ v: 6, ttl: 60, n: '1.2.3', pa: PROVIDER_INFRA_ASNS })
    expect(fill.xd).toEqual([snippetDeviceHash('com.edge.app', excludedDevices[0]), snippetDeviceHash('com.edge.app', excludedDevices[1])])
    expect(fill.xd.every((hash: string) => /^[0-9a-f]{8}$/.test(hash))).toBe(true)
    // channel_device_count was above zero: still the short TTL with nobody to exclude.
    expect(readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, excludedDevices: [] })))).toMatchObject({ v: 6, ttl: 60, xd: [] })
    const builtin = readFill(await fillFrom(ENABLED_ENV, c => setSnippetBuiltinFill(c, 'com.edge.app', { ...ANSWER, versionName: 'builtin' }, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule: { prod: true, dev: true, device: true, emulator: true }, excludedDevices })))
    expect(builtin).toMatchObject({ v: 6, ttl: 60, n: 'builtin', b: { prod: true } })
    // Too many overrides, or a KV canary cohort: no fill.
    const many = Array.from({ length: SNIPPET_EDGE_MAX_EXCLUDED_DEVICES + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    expect(readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, excludedDevices: many })))).toBeNull()
    const canary = async (c: any) => {
      markPluginStateServed(c)
      await setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, excludedDevices })
    }
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: '25%' }, canary))).toBeNull()
    // Shared authoritative KV answers keep the full fill TTL: every channel_devices write purges pluginStateAppCacheTag.
    const sharedKvExcluded = readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, canary))
    expect(sharedKvExcluded).toMatchObject({ v: 6, ks: 0, ttl: 3600, n: '1.2.3' })
    expect(sharedKvExcluded.tags.split(',')).toContain('capgo-plugin-state-com.edge.app')
    expect(sharedKvExcluded.tags.split(',')).toContain('capgo-plugin-state-com.edge.app:snippet')
  })

  it('never teach a KV canary cohort an already-on-builtin answer', async () => {
    const rule = { prod: true, dev: true, device: true, emulator: true }
    const builtin = { ...ANSWER, versionName: 'builtin' }
    const fromKv = async (c: any) => {
      markPluginStateServed(c)
      await setSnippetBuiltinFill(c, 'com.edge.app', builtin, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule })
    }
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: '25%' }, fromKv))).toBeNull()
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'false' }, fromKv))).toBeNull()
    // Shared KV answers serve every device at the normal fill TTL (authoritative defaults on at 100%).
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on' }, fromKv))).toMatchObject({ v: 5, ks: 0, ttl: 3600, n: 'builtin' })
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKv))).toMatchObject({ v: 5, ks: 0, ttl: 3600, n: 'builtin' })
  })

  it('describe an auto-update strategy block as a v7 fill keyed on the device values it depends on', async () => {
    const rule = { a: 'disableAutoUpdateMetadata' as const, vb: '0.9.317-native.0.0.5', pv: '7.40.0', ob: false }
    const fill = readFill(await fillFrom(ENABLED_ENV, c => setSnippetBlockedFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: true, legacyChannelSelfStore: false, rule })))
    expect(fill).toMatchObject({ v: 7, e: 'updates', n: '1.2.3', k: null, cs: false, ttl: 3600, pa: PROVIDER_INFRA_ASNS, bl: rule })
    expect(fill.tags.split(',')).toEqual(['capgo-updates-com.edge.app', 'capgo-updates-com.edge.app:versions', SNIPPET_EDGE_ANSWERS_TAG])
    // A few overrides: listed, short TTL, still v7.
    const listed = readFill(await fillFrom(ENABLED_ENV, c => setSnippetBlockedFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule, excludedDevices: ['00000000-0000-4000-8000-0000000000AA'] })))
    expect(listed).toMatchObject({ v: 7, ttl: 60, xd: [snippetDeviceHash('com.edge.app', '00000000-0000-4000-8000-0000000000AA')], bl: rule })
    // A KV canary cohort teaches nothing; shared KV answers do, at the full fill TTL.
    const fromKv = async (c: any) => {
      markPluginStateServed(c)
      await setSnippetBlockedFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule })
    }
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: '25%' }, fromKv))).toBeNull()
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKv))).toMatchObject({ v: 7, ks: 0, ttl: 3600 })
    const fromKvExcluded = async (c: any) => {
      markPluginStateServed(c)
      await setSnippetBlockedFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule, excludedDevices: ['00000000-0000-4000-8000-0000000000AA'] })
    }
    expect(readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKvExcluded))).toMatchObject({ v: 7, ks: 0, ttl: 3600, xd: [snippetDeviceHash('com.edge.app', '00000000-0000-4000-8000-0000000000AA')] })
    expect(readFill(await fillFrom({}, c => setSnippetBlockedFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, rule })))).toBeNull()
  })

  it('never outlive the trial behind a valid plan', async () => {
    const soon = { ...ANSWER, planValidUntil: Date.now() + 120_000 }
    const ttl = readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', soon, { blockProviderInfraRequests: false, legacyChannelSelfStore: false }))).ttl
    expect(ttl).toBeGreaterThan(110)
    expect(ttl).toBeLessThanOrEqual(120)
    expect(readFill(await fillFrom(ENABLED_ENV, c => setSnippetStatsFill(c, 'com.edge.app', { ...STATS_FILL, planValidUntil: Date.now() + 500 })))).toBeNull()
  })

  it('list the stats actions the snippet may answer, never installs or failures', async () => {
    const fill = readFill(await fillFrom(ENABLED_ENV, c => setSnippetStatsFill(c, 'com.edge.app', STATS_FILL)))
    expect(fill.actions).toEqual(SNIPPET_EDGE_STATS_ACTIONS)
    expect(fill.actions).toContain('ping')
    expect(fill.actions).not.toContain('set')
    expect(fill.actions.some((action: string) => action.endsWith('_fail'))).toBe(false)
  })

  it('cap the TTL to 30s for an answer from a replica measured behind, including read cache hits', async () => {
    try {
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_OC', { status: 'lagging', max_lag_seconds: 2400 })
      // Read cache hit: no query ran, the caller names the replica.
      const lagging = readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, replicaSource: 'HYPERDRIVE_CAPGO_READ_OC' })))
      expect(lagging.ttl).toBe(30)
      // Same answer from a replica with no lag figure keeps the TTL (fail open).
      const unmeasured = readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, replicaSource: 'HYPERDRIVE_CAPGO_READ_HK' })))
      expect(unmeasured.ttl).toBe(3600)
    }
    finally {
      resetReplicationLagMemory()
    }
  })

  it('stay off without the switch, a purge target, or for apps the snippet cannot check', async () => {
    const write = (c: any) => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false })
    expect(readFill(await fillFrom({ CF_CACHE_PURGE_TOKEN: 'token', SNIPPET_EDGE_ANSWER: 'off' }, write))).toBeNull()
    expect(readFill(await fillFrom({ SNIPPET_EDGE_ANSWER: 'on' }, write))).toBeNull()
    expect(readFill(await fillFrom({ ...ENABLED_ENV, LIMITED_APPS: JSON.stringify([{ id: 'com.edge.app', ignore: 0.5 }]) }, write))).toBeNull()
  })

  it('hand the provider networks to the snippet on /updates only (never /stats or /channel_self)', async () => {
    const updates = readFill(await fillFrom(ENABLED_ENV, c => setSnippetUpdatesFill(c, 'com.edge.app', ANSWER, { blockProviderInfraRequests: true, legacyChannelSelfStore: false })))
    expect(updates).toMatchObject({ v: 3, pa: PROVIDER_INFRA_ASNS })
    expect(updates.pa).toEqual(expect.arrayContaining([15169, 714, 6185]))

    const stats = readFill(await fillFrom(ENABLED_ENV, c => setSnippetStatsFill(c, 'com.edge.app', { planValidUntil: STATS_FILL.planValidUntil })))
    expect(stats.v).toBe(2)
    expect(stats.pa).toBeUndefined()

    const channelSelf = readFill(await fillFrom(ENABLED_ENV, c => setSnippetChannelSelfFill(c, 'com.edge.app', { planValidUntil: STATS_FILL.planValidUntil })))
    expect(channelSelf.v).toBe(8)
    expect(channelSelf.pa).toBeUndefined()
  })

  it('describe a get channel answer as a v8 fill by default and allow opting out or throttling via SNIPPET_EDGE_CHANNEL_SELF', async () => {
    const write = (c: any) => setSnippetChannelSelfFill(c, 'com.edge.app', { planValidUntil: STATS_FILL.planValidUntil })
    // Defaults to `on` (bounded by SNIPPET_EDGE_ANSWER).
    const defaultFill = readFill(await fillFrom(ENABLED_ENV, write))
    expect(defaultFill).toMatchObject({ v: 8, e: 'channel_self', ks: 0, bps: 10000, ttl: 3600 })
    expect(defaultFill.tags.split(',')).toEqual(['capgo-updates-com.edge.app', 'capgo-updates-com.edge.app:versions', SNIPPET_EDGE_ANSWERS_TAG])
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_CHANNEL_SELF: 'off' }, write))).toBeNull()
    expect(readFill(await fillFrom({ SNIPPET_EDGE_CHANNEL_SELF: 'on', SNIPPET_EDGE_ANSWER: 'off', CF_CACHE_PURGE_TOKEN: 'token' }, write))).toBeNull()
    const throttled = readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_CHANNEL_SELF: '25%' }, write))
    expect(throttled).toMatchObject({ v: 8, e: 'channel_self', ks: 0, bps: 2500, ttl: 3600 })
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_CHANNEL_SELF: 'on', LIMITED_APPS: JSON.stringify([{ id: 'com.edge.app', ignore: 0.5 }]) }, write))).toBeNull()
  })

  it('answer 10% of devices while the switch is unset', async () => {
    const headers = await fillFrom({ CF_CACHE_PURGE_TOKEN: 'token' }, c => setSnippetStatsFill(c, 'com.edge.app', STATS_FILL))
    expect(readFill(headers)).toMatchObject({ e: 'stats', bps: 1000 })
  })

  it('carry the share and TTL settings', async () => {
    const headers = await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_ANSWER: '2.5%', SNIPPET_EDGE_ANSWER_TTL_SECONDS: '99999' }, c => setSnippetStatsFill(c, 'com.edge.app', STATS_FILL))
    expect(readFill(headers)).toMatchObject({ e: 'stats', bps: 250, ttl: 3600 })
  })

  it('tell the snippet about limited IPs only while answers are on', async () => {
    const resetAt = Date.UTC(2026, 9, 6, 12, 0, 0)
    expect((await fillFrom(ENABLED_ENV, c => setSnippetIpLimitHeader(c, resetAt))).get(SNIPPET_EDGE_IP_LIMIT_HEADER)).toBe(String(resetAt / 1000))
    expect((await fillFrom({}, c => setSnippetIpLimitHeader(c, resetAt))).get(SNIPPET_EDGE_IP_LIMIT_HEADER)).toBeNull()
  })
})

describe('snippet edge stats replay', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  const updatesStat = { e: 'updates', b: '{"app_id":"com.edge.app"}', n: '1.2.3' }

  function logLine(stat: unknown, extra: Record<string, unknown> = {}) {
    return JSON.stringify({ ClientIP: '203.0.113.7', ClientCountry: 'fr', ResponseHeaders: { 'x-capgo-edge-stat': encodeStat(stat) }, ...extra })
  }

  it('decodes the snippet stat header and Logpush lines', () => {
    expect(decodeSnippetEdgeStat(encodeStat(updatesStat))).toEqual(updatesStat)
    expect(decodeSnippetEdgeStat(encodeStat({ e: 'updates', b: '{}' }))).toBeNull()
    // v7: the blocked stat comes back; anything else in `a` is refused.
    expect(decodeSnippetEdgeStat(encodeStat({ ...updatesStat, a: 'disableAutoUpdateMetadata' }))).toEqual({ ...updatesStat, a: 'disableAutoUpdateMetadata' })
    expect(decodeSnippetEdgeStat(encodeStat({ ...updatesStat, a: 'noNew' }))).toBeNull()
    expect(decodeSnippetEdgeStat(encodeStat({ e: 'stats', b: '{}', a: 'disableAutoUpdateMetadata' }))).toBeNull()
    expect(decodeSnippetEdgeStat('%%%')).toBeNull()
    expect(parseLogpushLine(logLine(updatesStat))).toEqual({ ...updatesStat, ip: '203.0.113.7', country: 'FR' })
    expect(parseLogpushLine(logLine(updatesStat, { EdgeStartTimestamp: 1791892800123456789 }))?.t).toBe(1791892800123)
    expect(parseLogpushLine(logLine(updatesStat, { ClientASN: 3215 }))?.asn).toBe(3215)
    expect(parseLogpushLine(logLine(updatesStat, { ClientASN: 0 }))?.asn).toBeUndefined()
    expect(parseLogpushLine(JSON.stringify({ ClientIP: '203.0.113.7', ResponseHeaders: {} }))).toBeNull()
    const stats = { invalid: 0 }
    expect(parseLogpushLine('not json x-capgo-edge-stat', stats)).toBeNull()
    expect(parseLogpushLine(JSON.stringify({ ResponseHeaders: { 'x-capgo-edge-stat': encodeStat(updatesStat).slice(0, 20) } }), stats)).toBeNull()
    expect(stats.invalid).toBe(2)
  })

  it('streams gzip Logpush files line by line', async () => {
    const file = gzipSync([logLine(updatesStat), JSON.stringify({ ClientIP: '1.1.1.1' }), logLine({ e: 'stats', b: '[]' })].join('\n'))
    const records = []
    for await (const record of readLogpushRecords(new Response(file).body!))
      records.push(record)
    expect(records.map(record => record.e)).toEqual(['updates', 'stats'])
  })

  it('produces exact parity across multi-chunk NDJSON streams with split UTF-8, CRLF, empty lines, and trailing lines', async () => {
    const emojiStat = { e: 'stats' as const, b: JSON.stringify({ app_id: 'com.edge.app', note: 'hello 😀 café 日本語' }) }
    const channelStat = { e: 'channel_self' as const, b: JSON.stringify({ app_id: 'com.edge.app', device_id: 'dev-1' }) }
    const onPremLine = JSON.stringify({
      ClientRequestPath: '/updates',
      ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.stream' },
    })
    const invalidLine = JSON.stringify({ ResponseHeaders: { 'x-capgo-edge-stat': '!!!bad!!!' } })
    const rawText = [
      '',
      logLine(updatesStat),
      `${logLine(emojiStat)}\r`,
      '',
      '\r',
      onPremLine,
      invalidLine,
      logLine(channelStat),
    ].join('\n') // intentionally no trailing newline

    const rawBytes = new TextEncoder().encode(rawText)
    const gzipBytes = gzipSync(rawBytes)

    async function collect(bytes: Uint8Array, chunkSize: number) {
      let offset = 0
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.byteLength) {
            controller.close()
            return
          }
          const end = Math.min(offset + chunkSize, bytes.byteLength)
          controller.enqueue(bytes.subarray(offset, end))
          offset = end
        },
      })
      const stats = { invalid: 0 }
      const onPremTotals = new Map<string, { appId: string, kind: 'get' | 'stats', count: number }>()
      const records = []
      for await (const record of readLogpushRecords(stream, stats, onPremTotals))
        records.push(record)
      return { records, stats, onPrem: [...onPremTotals.values()] }
    }

    const baseline = await collect(rawBytes, rawBytes.byteLength)
    expect(baseline.records).toHaveLength(3)
    expect(baseline.records[1]!.b).toBe(emojiStat.b)
    expect(baseline.stats.invalid).toBe(1)
    expect(baseline.onPrem).toEqual([{ appId: 'com.oss.stream', kind: 'get', count: 1 }])

    // Tiny odd chunk sizes split both UTF-8 multi-byte characters and JSON lines across many stream chunks.
    for (const chunkSize of [1, 3, 7, 19, 64, 256]) {
      expect(await collect(rawBytes, chunkSize)).toEqual(baseline)
      expect(await collect(gzipBytes, chunkSize)).toEqual(baseline)
    }
  })

  it('parses record.b once during chunking, reuses serialized JSON chunks, and matches TextEncoder UTF-8 byte lengths', () => {
    const records = [
      { e: 'updates' as const, b: JSON.stringify({ app_id: 'com.edge.app', device_id: 'd1', note: 'café 😀' }), n: '1.2.3' },
      { e: 'stats' as const, b: JSON.stringify([{ app_id: 'com.edge.app', device_id: 'd1', action: 'app_moved_to_foreground', platform: 'ios', version_build: '1.0.0' }]) },
      { e: 'stats' as const, b: JSON.stringify({ app_id: 'com.edge.app', device_id: 'd2', action: 'ping', text: '日本語' }) },
      { e: 'channel_self' as const, b: JSON.stringify({ app_id: 'com.edge.app', device_id: 'd3' }) },
    ]

    const encoder = new TextEncoder()
    for (const record of records)
      expect(recordSize(record)).toBe(encoder.encode(JSON.stringify(record)).byteLength)
    // Valid surrogate pairs (4-byte UTF-8) and lone surrogates both match TextEncoder byte lengths.
    const surrogateCases = [
      { e: 'stats' as const, b: `{"pair":"😀","loneHigh":"\uD800x","loneLow":"x\uDC00","trailingHigh":"\uD800"}` },
    ]
    for (const record of surrogateCases)
      expect(recordSize(record)).toBe(encoder.encode(JSON.stringify(record)).byteLength)

    const parseSpy = vi.spyOn(JSON, 'parse')
    const { chunks, ends, serializedChunks } = chunkSnippetEdgeRecordsWithEnds(
      records,
      100_000,
      (record, setParsed) => {
        setParsed?.(JSON.parse(record.b))
        return true
      },
    )
    expect(parseSpy).toHaveBeenCalledTimes(records.length)
    parseSpy.mockRestore()

    expect(chunks).toHaveLength(1)
    expect(ends).toEqual([records.length])
    expect(serializedChunks).toEqual(chunks.map(chunk => JSON.stringify(chunk)))
  })

  it('chunks records under the Analytics Engine and queue limits', () => {
    const many = Array.from({ length: 120 }, () => ({ e: 'updates' as const, b: '{}', n: '1' }))
    const chunks = chunkSnippetEdgeRecords(many)
    expect(chunks.map(chunk => chunk.length)).toEqual([100, 20])

    const batch = { e: 'stats' as const, b: JSON.stringify(Array.from({ length: 30 }, () => ({}))) }
    expect(chunkSnippetEdgeRecords([batch, batch]).map(chunk => chunk.length)).toEqual([1, 1])
    // Too big to ever fit a chunk: dropped instead of failing the file.
    const huge = { e: 'stats' as const, b: JSON.stringify(Array.from({ length: 60 }, () => ({}))) }
    expect(chunkSnippetEdgeRecords([huge])).toEqual([])

    const groups = groupForSendBatch(Array.from({ length: 250 }, () => [many[0]!]))
    expect(groups.map(group => group.length)).toEqual([100, 100, 50])
  })

  it('sizes chunks in UTF-8 bytes, as the queue limit does', () => {
    // 1000 emoji: 2000 UTF-16 units, 4000 UTF-8 bytes each.
    const emoji = { e: 'stats' as const, b: JSON.stringify({ metadata: { message: '😀'.repeat(1000) } }) }
    expect(recordSize(emoji)).toBeGreaterThan(4000)
    for (const chunk of chunkSnippetEdgeRecords(Array.from<typeof emoji>({ length: 60 }).fill(emoji)))
      expect(new TextEncoder().encode(JSON.stringify({ snippetEdgeStats: chunk })).byteLength).toBeLessThan(128 * 1024)
  })

  it('recognises queue message shapes', () => {
    expect(isSnippetEdgeReplayMessage({ snippetEdgeStats: [] })).toBe(true)
    expect(isSnippetEdgeReplayMessage({ object: { key: 'a' } })).toBe(false)
    expect(isSnippetEdgeFileResumeMessage({ snippetEdgeStatsFile: 'a.log.gz', fromGroup: 2 })).toBe(true)
    expect(isSnippetEdgeFileResumeMessage({ snippetEdgeStatsFile: 'a.log.gz', fromRecord: 0 })).toBe(true)
    expect(isSnippetEdgePackedReplayMessage({ snippetEdgeStatsPacked: [new Uint8Array(1)] })).toBe(true)
    expect(isSnippetEdgePackedReplayMessage({ snippetEdgeStatsPacked: ['x'] })).toBe(false)
    expect(isSnippetEdgeFileResumeMessage({ snippetEdgeStatsFile: 'a.log.gz' })).toBe(false)
    expect(getR2NotificationObjectKey({ action: 'PutObject', object: { key: '20261006/a.log.gz' } })).toBe('20261006/a.log.gz')
    expect(getR2NotificationObjectKey({ action: 'DeleteObject', object: { key: 'a' } })).toBeNull()
  })

  it('replays an up-to-date answer as its stats only', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const body = {
      app_id: 'com.edge.app',
      device_id: '00000000-0000-4000-8000-00000000000A',
      platform: 'ios',
      version_name: '1.2.3',
      version_build: '2.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
    }
    const request = buildReplayRequest({ e: 'updates', b: JSON.stringify(body), n: '1.2.3', ip: '203.0.113.7', country: 'FR' })
    expect(request.headers.get('cf-connecting-ip')).toBe('203.0.113.7')
    expect((request as any).cf).toEqual({ country: 'FR' })
    expect((buildReplayRequest({ e: 'stats', b: '{}', country: 'FR', asn: 3215 }) as any).cf).toEqual({ country: 'FR', asn: 3215 })

    const outer = new Hono()
    outer.route('/updates', app)
    const result = await replaySnippetEdgeRecords(
      [{ e: 'updates', b: JSON.stringify(body), n: '1.2.3' }],
      replayRequest => outer.fetch(replayRequest),
    )
    expect(result).toEqual({ replayed: 1, failed: [], rejected: 0 })
    // Owner and custom id setting come from the owner cache, not from the header.
    expect(getAppOwnerWithEdgeCache).toHaveBeenCalledWith(expect.anything(), 'com.edge.app', expect.anything(), ['mau'], { rethrowReadOnlyConnectionErrors: true })
    expect(createStatsMau).toHaveBeenCalledWith(expect.anything(), body.device_id.toLowerCase(), 'com.edge.app', 'org-1', 'ios', '2.0.0')
    expect(sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ device_id: body.device_id.toLowerCase(), custom_id: undefined }), [{ action: 'noNew', versionName: '1.2.3' }], false, expect.objectContaining({ platform: true, version_build: true }))
  })

  it('applies the app collection opt-outs to replayed answers, as the worker does', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const outer = new Hono()
    outer.route('/updates', app)
    const optedOut = { value: { owner_org: 'org-1', allow_device_custom_id: false, device_data_collection: { platform: false, version_build: false } } as any, hit: true }
    const upToDate = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000C', platform: 'ios', version_name: '1.2.3', version_build: '2.0.0', plugin_version: '7.40.0', is_emulator: false, is_prod: true }
    const builtin = { ...upToDate, version_name: 'builtin' }
    getAppOwnerWithEdgeCache.mockResolvedValueOnce(optedOut).mockResolvedValueOnce(optedOut)
    createStatsMau.mockClear()
    sendStatsAndDevice.mockClear()
    expect(await replaySnippetEdgeRecords([{ e: 'updates', b: JSON.stringify(upToDate), n: '1.2.3' }, { e: 'updates', b: JSON.stringify(builtin), n: 'builtin' }], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 2, failed: [], rejected: 0 })
    // mauPlatformForCollection / mauVersionBuildForCollection, like updateWithPG.
    expect(createStatsMau).toHaveBeenCalledTimes(2)
    for (const call of createStatsMau.mock.calls as unknown as unknown[][])
      expect(call.slice(4)).toEqual(['', null])
    expect(sendStatsAndDevice).toHaveBeenCalledTimes(1)
    expect(sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.anything(), [{ action: 'noNew', versionName: '1.2.3' }], false, expect.objectContaining({ platform: false, version_build: false }))
  })

  it('replays an already-on-builtin answer as its MAU only', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const outer = new Hono()
    outer.route('/updates', app)
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000B', platform: 'android', version_name: 'builtin', version_build: '3.1.0', plugin_version: '7.40.0', is_emulator: false, is_prod: true }
    createStatsMau.mockClear()
    sendStatsAndDevice.mockClear()
    expect(await replaySnippetEdgeRecords([{ e: 'updates', b: JSON.stringify(body), n: 'builtin' }], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(createStatsMau).toHaveBeenCalledWith(expect.anything(), body.device_id.toLowerCase(), 'com.edge.app', 'org-1', 'android', '3.1.0')
    // updateWithPG writes no device state for already_on_builtin.
    expect(sendStatsAndDevice).not.toHaveBeenCalled()
  })

  it('replays an auto-update strategy block as the MAU and the blocked stat', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const outer = new Hono()
    outer.route('/updates', app)
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000D', platform: 'ios', version_name: '1.2.0', version_build: '0.9.317-native.0.0.5', plugin_version: '7.40.0', is_emulator: false, is_prod: true }
    createStatsMau.mockClear()
    sendStatsAndDevice.mockClear()
    const record = { e: 'updates' as const, b: JSON.stringify(body), n: '1.2.3', a: 'disableAutoUpdateMetadata' as const }
    expect(await replaySnippetEdgeRecords([record], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(createStatsMau).toHaveBeenCalledWith(expect.anything(), body.device_id.toLowerCase(), 'com.edge.app', 'org-1', 'ios', '0.9.317-native.0.0.5')
    // The stat updateWithPG writes for this block, against the channel's bundle.
    expect(sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.anything(), [{ action: 'disableAutoUpdateMetadata', versionName: '1.2.3' }], false, expect.anything())
  })

  it('replays a get channel answer as the getChannel stat the worker writes', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
    const outer = new Hono()
    outer.route('/channel_self', app)
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000E', platform: 'android', version_name: '1.2.3', version_build: '2.0', plugin_version: '7.40.0', is_emulator: false, is_prod: true, channel: 'beta' }
    const request = buildReplayRequest({ e: 'channel_self', b: JSON.stringify(body) })
    expect(request.method).toBe('PUT')
    expect(new URL(request.url).pathname).toBe('/channel_self')
    expect(decodeSnippetEdgeStat(encodeStat({ e: 'channel_self', b: '{}' }))).toEqual({ e: 'channel_self', b: '{}' })
    expect(decodeSnippetEdgeStat(encodeStat({ e: 'channel_self', b: '{}', a: 'disableAutoUpdateMetadata' }))).toBeNull()
    createStatsMau.mockClear()
    sendStatsAndDevice.mockClear()
    getAppOwnerWithEdgeCache.mockClear()
    expect(await replaySnippetEdgeRecords([{ e: 'channel_self', b: JSON.stringify(body) }], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(getAppOwnerWithEdgeCache).toHaveBeenCalledWith(expect.anything(), 'com.edge.app', expect.anything(), ['mau'], { rethrowReadOnlyConnectionErrors: true })
    expect(sendStatsAndDevice).toHaveBeenCalledTimes(1)
    expect(sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ device_id: body.device_id.toLowerCase(), app_id: 'com.edge.app', version_build: '2.0.0' }), [{ action: 'getChannel' }])
    // The worker writes no MAU for a get channel answer.
    expect(createStatsMau).not.toHaveBeenCalled()
  })

  it('skips the get channel replay of a deleted app and retries a failed owner read', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts')
    const outer = new Hono()
    outer.route('/channel_self', app)
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000F', platform: 'ios', version_name: '1.2.3', version_build: '2.0', plugin_version: '8.1.0', is_emulator: false, is_prod: true }
    sendStatsAndDevice.mockClear()
    getAppOwnerWithEdgeCache.mockResolvedValueOnce({ value: null, hit: false })
    expect(await replaySnippetEdgeRecords([{ e: 'channel_self', b: JSON.stringify(body) }], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(sendStatsAndDevice).not.toHaveBeenCalled()
    getAppOwnerWithEdgeCache.mockResolvedValueOnce({ value: null, hit: false, lookupFailed: true } as any)
    const failed = await replaySnippetEdgeRecords([{ e: 'channel_self', b: JSON.stringify(body) }], replayRequest => outer.fetch(replayRequest))
    expect(failed.failed).toHaveLength(1)
    expect(sendStatsAndDevice).not.toHaveBeenCalled()
  })

  it('skips an up-to-date answer of a deleted app', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    getAppOwnerWithEdgeCache.mockResolvedValueOnce({ value: null, hit: false })
    const outer = new Hono()
    outer.route('/updates', app)
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000A', platform: 'ios', version_name: '1.2.3', version_build: '2.0', plugin_version: '7.40.0', is_emulator: false, is_prod: true }
    expect(await replaySnippetEdgeRecords([{ e: 'updates', b: JSON.stringify(body), n: '1.2.3' }], replayRequest => outer.fetch(replayRequest))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(sendStatsAndDevice).not.toHaveBeenCalled()
  })

  it('returns failed records for another attempt and counts rejected events', async () => {
    const records = [
      { e: 'stats' as const, b: '"5xx"' },
      { e: 'stats' as const, b: '"throw"' },
      { e: 'stats' as const, b: '"4xx"' },
      { e: 'stats' as const, b: '"error"' },
      { e: 'stats' as const, b: '"batch"' },
      { e: 'stats' as const, b: '"ok"' },
    ]
    const result = await replaySnippetEdgeRecords(records, async (request) => {
      const kind = JSON.parse(await request.text())
      if (kind === 'throw')
        throw new Error('rate limiter down')
      if (kind === '5xx')
        return new Response('{}', { status: 503 })
      if (kind === '4xx')
        return Response.json({ error: 'invalid_json_body' }, { status: 400 })
      if (kind === 'error')
        return Response.json({ error: 'semver_error' })
      if (kind === 'batch')
        return Response.json({ status: 'ok', results: [{ status: 'ok' }, { status: 'error' }, { status: 'error' }] })
      return Response.json({ status: 'ok' })
    })
    expect(result.failed.map(record => record.b).sort()).toEqual(['"5xx"', '"throw"'])
    expect(result.rejected).toBe(4)
    expect(result.replayed).toBe(4)
  })

  it('marks old replays so they skip device state', () => {
    const now = Date.now()
    const context = (eventTime?: number) => {
      const request = new Request('https://plugin.capgo.app/stats')
      markSnippetEdgeReplay(request, { endpoint: 'stats', eventTime })
      return { req: { raw: request } } as any
    }
    expect(isStaleSnippetEdgeReplay(context(now - 60_000), now)).toBe(false)
    expect(isStaleSnippetEdgeReplay(context(now - 11 * 60_000), now)).toBe(true)
    expect(isStaleSnippetEdgeReplay(context(undefined), now)).toBe(false)
    expect(isStaleSnippetEdgeReplay({ req: { raw: new Request('https://plugin.capgo.app/stats') } } as any, now)).toBe(false)
  })
})

describe('snippet edge stats queue', () => {
  const stat = (n: number) => ({ e: 'updates' as const, b: `{"app_id":"com.edge.app","n":${n}}`, n: '1.2.3' })
  // ~1 KB of random hex: compresses ~2x, so a big file spans several messages and sendBatch calls.
  const noisyStat = (n: number) => ({ e: 'updates' as const, b: `{"app_id":"com.edge.app","n":${n},"pad":"${Array.from(crypto.getRandomValues(new Uint8Array(500)), byte => byte.toString(16).padStart(2, "0")).join("")}"}`, n: '1.2.3' })

  function logFile(count: number, make: (n: number) => object = stat) {
    return Array.from({ length: count }, (_, index) => JSON.stringify({ ResponseHeaders: { 'x-capgo-edge-stat': encodeStat(make(index)) } })).join('\n')
  }

  /** Records of every replay message: packed (new) and plain (legacy or failed-record retries). */
  async function recordsOf(messages: unknown[]) {
    const records: any[] = []
    for (const message of messages) {
      if (isSnippetEdgePackedReplayMessage(message)) {
        for (const part of message.snippetEdgeStatsPacked)
          records.push(...await unpackSnippetEdgeChunk(part))
      }
      else if (isSnippetEdgeReplayMessage(message)) {
        records.push(...message.snippetEdgeStats)
      }
    }
    return records
  }

  function buildEnv(file: string | null) {
    const objects = new Map<string, string>(file === null ? [] : [['20261014/a.log', file]])
    const sent: unknown[] = []
    const sendRequests: { body: unknown, contentType?: string }[] = []
    const env = {
      SNIPPET_EDGE_STATS_LOGS: {
        get: vi.fn(async (key: string) => objects.has(key) ? { body: new Response(objects.get(key)).body, text: async () => objects.get(key)! } : null),
        put: vi.fn(async (key: string, value: string) => {
          objects.set(key, value)
        }),
        delete: vi.fn(async (key: string) => {
          objects.delete(key)
        }),
      },
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch: vi.fn(async (messages: { body: unknown, contentType?: string }[]) => {
          sendRequests.push(...messages)
          sent.push(...messages.map(message => message.body))
        }),
        send: vi.fn(async (body: unknown, _options?: unknown) => {
          sent.push(body)
        }),
      },
    }
    return { env: env as any, objects, sent, sendRequests }
  }

  const notification = { action: 'PutObject', object: { key: '20261014/a.log' } }

  it('packs many chunks into one v8 message under one 64 KB billing unit', async () => {
    const { env, objects, sent, sendRequests } = buildEnv(logFile(1200))
    await handleSnippetEdgeStatsMessage(env, 'm1', notification, vi.fn())
    // 1200 up-to-date records (2 AE points each) = 12 chunks of 100: one packed message instead of 12.
    expect(sent).toHaveLength(1)
    expect(sendRequests[0]!.contentType).toBe('v8')
    const parts = (sent[0] as any).snippetEdgeStatsPacked as Uint8Array[]
    expect(parts).toHaveLength(12)
    expect(parts.reduce((total, part) => total + part.byteLength, 0)).toBeLessThan(64 * 1024)
    const records = await recordsOf(sent)
    expect(records.map(record => record.b)).toEqual(Array.from({ length: 1200 }, (_, index) => stat(index).b))
    // One sendBatch: no progress object written (a class A write that also notifies the files queue).
    expect(env.SNIPPET_EDGE_STATS_LOGS.put).not.toHaveBeenCalled()
    expect(objects.size).toBe(0)
  })

  it('groups packed chunks by compressed size and relay limit', () => {
    const part = (size: number) => new Uint8Array(size)
    expect(groupPackedChunks(Array.from({ length: 50 }, () => part(100))).map(message => message.length)).toEqual([24, 24, 2])
    expect(groupPackedChunks([part(40_000), part(30_000), part(10_000)]).map(message => message.length)).toEqual([1, 2])
    const groups = groupPackedForSendBatch(Array.from({ length: 10 }, () => [part(55_000)]))
    expect(groups.map(group => group.length)).toEqual([4, 4, 2])
  })

  it('keeps every packed message under the 60 KB cap for poorly compressible records, losslessly', async () => {
    // Random bytes as latin1 text: gzip barely shrinks them, the worst case for the cap.
    const incompressible = (n: number) => ({ e: 'updates' as const, b: `{"n":${n},"pad":"${Array.from(crypto.getRandomValues(new Uint8Array(1500)), byte => byte.toString(36).padStart(2, '0')).join('')}"}`, n: '1.2.3' })
    const { env, sent } = buildEnv(logFile(400, incompressible))
    await handleSnippetEdgeStatsMessage(env, 'm1', notification, vi.fn())
    const messages = sent.filter(message => isSnippetEdgePackedReplayMessage(message)) as any[]
    expect(messages.length).toBeGreaterThan(1)
    for (const message of messages)
      expect(message.snippetEdgeStatsPacked.reduce((total: number, part: Uint8Array) => total + part.byteLength, 0)).toBeLessThanOrEqual(60_000)
    expect((await recordsOf(sent)).map(record => JSON.parse(record.b).n)).toEqual(Array.from({ length: 400 }, (_, index) => index))
  })

  it('round-trips a chunk through gzip', async () => {
    const chunk = [stat(1), { e: 'stats' as const, b: '[{"x":"😀"}]', ip: '1.2.3.4', t: 1 }]
    expect(await unpackSnippetEdgeChunk(await packSnippetEdgeChunk(chunk))).toEqual(chunk)
  })

  it('queues a file once, then deletes it so a repeated notification replays nothing', async () => {
    const { env, objects, sent } = buildEnv(logFile(120))
    await handleSnippetEdgeStatsMessage(env, 'm1', notification, vi.fn())
    expect(await recordsOf(sent)).toHaveLength(120)
    expect(objects.size).toBe(0)

    await handleSnippetEdgeStatsMessage(env, 'm2', notification, vi.fn())
    expect(await recordsOf(sent)).toHaveLength(120)
  })

  it('skips records already queued when the files message is retried', async () => {
    const file = logFile(1500, noisyStat)
    const { env, objects, sent } = buildEnv(file)
    await handleSnippetEdgeStatsMessage(env, 'm-full', notification, vi.fn())
    const full = await recordsOf(sent)
    expect(full).toHaveLength(1500)
    sent.length = 0
    objects.set('20261014/a.log', file)
    objects.set('.snippet-edge-progress/20261014/a.log', JSON.stringify({ recordsSent: 150 }))
    await handleSnippetEdgeStatsMessage(env, 'm-retry', notification, vi.fn())
    const retry = await recordsOf(sent)
    expect(retry).toEqual(full.slice(150))
    expect(objects.has('20261014/a.log')).toBe(false)
    expect(objects.has('.snippet-edge-progress/20261014/a.log')).toBe(false)
  })

  it('reads the legacy groupsSent progress of earlier deploys as chunks', async () => {
    const { env, objects, sent } = buildEnv(logFile(6000))
    objects.set('.snippet-edge-progress/20261014/a.log', JSON.stringify({ groupsSent: 1 }))
    await handleSnippetEdgeStatsMessage(env, 'm-legacy', notification, vi.fn())
    const allRecords = Array.from({ length: 6000 }, (_, index) => stat(index))
    const skippedRecords = recordIndexOfLegacyGroup(allRecords, 1)
    expect(skippedRecords).toBeGreaterThan(0)
    expect(skippedRecords % 50).toBe(0)
    expect((await recordsOf(sent)).map(record => record.b)).toEqual(allRecords.slice(skippedRecords).map(record => record.b))
    expect(objects.size).toBe(0)
  })

  it('resumes a legacy fromGroup message from the first chunk of that group', async () => {
    const { env, sent } = buildEnv(logFile(6000))
    await handleSnippetEdgeStatsMessage(env, 'm-legacy', { snippetEdgeStatsFile: '20261014/a.log', fromGroup: 1 }, vi.fn())
    const allRecords = Array.from({ length: 6000 }, (_, index) => stat(index))
    const skippedRecords = recordIndexOfLegacyGroup(allRecords, 1)
    expect(await recordsOf(sent)).toHaveLength(6000 - skippedRecords)
  })

  it('resumes a file from the record whose send failed, without sending earlier records again', async () => {
    const { env, objects, sent } = buildEnv(logFile(1500, noisyStat))
    let calls = 0
    env.SNIPPET_EDGE_STATS_REPLAY.sendBatch.mockImplementation(async (messages: { body: unknown }[]) => {
      if (++calls === 2)
        throw new Error('queue unavailable')
      sent.push(...messages.map(message => message.body))
    })
    await handleSnippetEdgeStatsMessage(env, 'm1', notification, vi.fn())
    const resume = sent.find(message => isSnippetEdgeFileResumeMessage(message)) as any
    expect(resume.snippetEdgeStatsFile).toBe('20261014/a.log')
    expect(resume.fromRecord).toBeGreaterThan(0)
    expect(objects.has('20261014/a.log')).toBe(true)
    expect(JSON.parse(objects.get('.snippet-edge-progress/20261014/a.log')!)).toEqual({ recordsSent: resume.fromRecord })

    await handleSnippetEdgeStatsMessage(env, 'm2', resume, vi.fn())
    const replayed = (await recordsOf(sent)).map(record => record.b)
    expect(replayed).toHaveLength(1500)
    expect(new Set(replayed).size).toBe(1500)
    expect(objects.has('20261014/a.log')).toBe(false)
    expect(objects.has('.snippet-edge-progress/20261014/a.log')).toBe(false)
  })

  it('queues only the failed records again, up to the attempt limit', async () => {
    const { env, sent } = buildEnv(null)
    const records = [stat(1), stat(2)]
    const handler = vi.fn(async (request: Request) => (await request.text()).includes('"n":1') ? new Response('{}', { status: 503 }) : Response.json({ status: 'ok' }))
    await handleSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStats: records }, handler)
    expect(sent).toEqual([{ snippetEdgeStats: [records[0]], attempt: 1 }])

    await handleSnippetEdgeStatsMessage(env, 'm2', { snippetEdgeStats: [records[0]], attempt: 2 }, handler)
    expect(sent).toHaveLength(1)
  })

  it('delivers every chunk of a packed message on its own as raw gzip bytes', async () => {
    const { env } = buildEnv(null)
    const chunks = [[stat(1), stat(2)], [stat(3)]]
    const parts = await Promise.all(chunks.map(packSnippetEdgeChunk))
    const body = { snippetEdgeStatsPacked: parts }
    const deliver = vi.fn(async (_id: string, _body: unknown) => undefined)
    await consumeSnippetEdgeStatsMessage(env, 'm1', body, deliver)
    expect(deliver.mock.calls).toEqual([
      ['m1:0', { snippetEdgeStatsGzipChunk: parts[0] }, { attempt: 1, maxAttempts: 3 }],
      ['m1:1', { snippetEdgeStatsGzipChunk: parts[1] }, { attempt: 1, maxAttempts: 3 }],
    ])
    expect(isSnippetEdgeGzipChunkMessage(deliver.mock.calls[0]![1])).toBe(true)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).not.toHaveBeenCalled()
  })

  it('passes legacy and other messages through unchanged', async () => {
    const { env } = buildEnv(null)
    const deliver = vi.fn(async (_id: string, _body: unknown) => undefined)
    await consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStats: [stat(1)] }, deliver)
    await consumeSnippetEdgeStatsMessage(env, 'm2', notification, deliver)
    expect(deliver.mock.calls).toEqual([['m1', { snippetEdgeStats: [stat(1)] }], ['m2', notification]])
  })

  it('queues only the failed chunks of a packed message again when some fail, without the delivered ones', async () => {
    const { env } = buildEnv(null)
    const parts = await Promise.all([[stat(1)], [stat(2)], [stat(3)]].map(packSnippetEdgeChunk))
    const deliver = vi.fn(async (id: string) => {
      if (id === 'm1:1')
        throw new Error('relay 503')
    })
    await expect(consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, deliver)).resolves.toBeUndefined()
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledOnce()
    const [resent, options] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[0]
    expect(options).toMatchObject({ contentType: 'v8', delaySeconds: 60 })
    expect(resent.attempts).toEqual([1])
    expect(await recordsOf([resent])).toEqual([stat(2)])
  })

  it('delivers packed chunks concurrently up to SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY', async () => {
    const { env } = buildEnv(null)
    const chunkCount = SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY * 2
    const parts = await Promise.all(Array.from({ length: chunkCount }, (_, index) => packSnippetEdgeChunk([stat(index + 1)])))
    let inFlight = 0
    let maxInFlight = 0
    const pendingResolvers: Array<() => void> = []
    const deliveredIds: string[] = []
    const deliver = vi.fn(async (id: string) => {
      deliveredIds.push(id)
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise<void>((resolve) => {
        pendingResolvers.push(() => {
          inFlight--
          resolve()
        })
        if (pendingResolvers.length >= SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY || deliveredIds.length === chunkCount) {
          queueMicrotask(() => {
            while (pendingResolvers.length > 0)
              pendingResolvers.shift()!()
          })
        }
      })
    })
    await consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, deliver)
    expect(deliver).toHaveBeenCalledTimes(chunkCount)
    expect(maxInFlight).toBe(SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).not.toHaveBeenCalled()
  })

  it('re-queues only failed chunks in original index order across concurrent waves', async () => {
    const { env } = buildEnv(null)
    const chunkCount = SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY + 4
    const parts = await Promise.all(Array.from({ length: chunkCount }, (_, index) => packSnippetEdgeChunk([stat(index + 1)])))
    const failingIndices = new Set([1, 4, chunkCount - 2])
    const deliver = vi.fn(async (id: string) => {
      const index = Number(id.split(':')[1])
      // Complete later chunks faster than earlier ones to ensure failed order is index-based, not completion-based.
      await new Promise(resolve => setTimeout(resolve, (chunkCount - index) * 2))
      if (failingIndices.has(index))
        throw new Error(`relay 503 for ${index}`)
    })
    await expect(consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, deliver)).resolves.toBeUndefined()
    expect(deliver).toHaveBeenCalledTimes(chunkCount)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledOnce()
    const [resent, options] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[0]
    expect(options).toMatchObject({ contentType: 'v8', delaySeconds: 60 })
    expect(resent.attempts).toEqual([1, 1, 1])
    expect(await recordsOf([resent])).toEqual([stat(2), stat(5), stat(chunkCount - 1)])
  })

  it('stops launching later waves on wave-1 outage while preserving unstarted attempt counts and progressing past persistently failing chunks', async () => {
    const { env } = buildEnv(null)
    const wave = SNIPPET_EDGE_PACKED_CHUNK_CONCURRENCY
    const parts = await Promise.all(Array.from({ length: wave * 2 }, (_, index) => packSnippetEdgeChunk([stat(index + 1)])))
    const deliveredLater: string[] = []
    const deliver = vi.fn(async (_id: string, chunk: any) => {
      const records = await unpackSnippetEdgeChunk(chunk.snippetEdgeStatsGzipChunk)
      const idx = Number(JSON.parse(records[0]!.b).n) - 1
      if (idx < wave)
        throw new Error('relay 503')
      deliveredLater.push(records[0]!.b)
    })

    // Round 1: wave 1 (0..wave-1) fails; wave 2 is not launched and keeps attempt count 0.
    await consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, deliver)
    expect(deliver).toHaveBeenCalledTimes(wave)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledTimes(1)
    const [round1] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[0]
    expect(round1.attempts).toEqual([...Array.from({ length: wave }, () => 1), ...Array.from({ length: wave }, () => 0)])

    // Round 2: wave 1 reaches attempt 2; wave 2 still keeps attempt count 0.
    await consumeSnippetEdgeStatsMessage(env, 'm2', round1, deliver)
    expect(deliver).toHaveBeenCalledTimes(wave * 2)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledTimes(2)
    const [round2] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[1]
    expect(round2.attempts).toEqual([...Array.from({ length: wave }, () => 2), ...Array.from({ length: wave }, () => 0)])

    // Round 3: wave 1 exhausts MAX_REPLAY_ATTEMPTS and is dropped; wave 2 is re-queued intact at attempt 0.
    await consumeSnippetEdgeStatsMessage(env, 'm3', round2, deliver)
    expect(deliver).toHaveBeenCalledTimes(wave * 3)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledTimes(3)
    const [round3] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[2]
    expect(round3.attempts).toBeUndefined()
    expect(await recordsOf([round3])).toEqual(Array.from({ length: wave }, (_, index) => stat(wave + index + 1)))

    // Round 4: untouched healthy chunks in wave 2 all succeed on their first attempt.
    await consumeSnippetEdgeStatsMessage(env, 'm4', round3, deliver)
    expect(deliveredLater).toHaveLength(wave)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledTimes(3)
  })

  it('bounds re-queues per chunk: a chunk is dropped only after its own third failure', async () => {
    const { env } = buildEnv(null)
    const parts = await Promise.all([[stat(1)], [stat(2)]].map(packSnippetEdgeChunk))
    const failChunk0 = vi.fn(async (id: string) => {
      if (id.endsWith(':0'))
        throw new Error('relay 503')
    })
    await consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, failChunk0)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[0][0].attempts).toEqual([1])
    await consumeSnippetEdgeStatsMessage(env, 'm2', { snippetEdgeStatsPacked: parts, attempts: [1, 0] }, failChunk0)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[1][0].attempts).toEqual([2])
    // Third failure of chunk 0: dropped, while chunk 1 succeeds and nothing is re-queued.
    await consumeSnippetEdgeStatsMessage(env, 'm3', { snippetEdgeStatsPacked: parts, attempts: [2, 0] }, failChunk0)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledTimes(2)
  })

  it('ignores malformed non-string action values in getR2NotificationObjectKey', () => {
    expect(getR2NotificationObjectKey({ action: 123, object: { key: 'log.ndjson.gz' } })).toBeNull()
    expect(getR2NotificationObjectKey({ action: null, object: { key: 'log.ndjson.gz' } })).toBeNull()
    expect(getR2NotificationObjectKey({ action: 'PutObject', object: { key: 'log.ndjson.gz' } })).toBe('log.ndjson.gz')
  })

  it('never drops a chunk that failed fewer than three times when other chunks failed before it', async () => {
    const { env } = buildEnv(null)
    const parts = await Promise.all([[stat(1)], [stat(2)], [stat(3)], [stat(4)]].map(packSnippetEdgeChunk))
    // Backward-compatible asymmetric attempts carried over from prior partial failures:
    // chunk 0 hits attempt 3 (dropped), chunks 1 & 2 stay under limit, chunk 3 succeeds.
    await consumeSnippetEdgeStatsMessage(env, 'r0', { snippetEdgeStatsPacked: parts, attempts: [2, 1, 0, 0] }, async (_id: string, chunk: any) => {
      const records = await unpackSnippetEdgeChunk(chunk.snippetEdgeStatsGzipChunk)
      const b = records[0]!.b
      if (b !== stat(4).b)
        throw new Error('relay 503')
    })
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).toHaveBeenCalledOnce()
    const [resent] = env.SNIPPET_EDGE_STATS_REPLAY.send.mock.calls[0]
    expect(resent.attempts).toEqual([2, 1])
    expect(await recordsOf([resent])).toEqual([stat(2), stat(3)])
  })

  it('throws so the message is retried when the re-send of a failed packed chunk fails', async () => {
    const { env } = buildEnv(null)
    env.SNIPPET_EDGE_STATS_REPLAY.send.mockRejectedValue(new Error('queue down'))
    const parts = await Promise.all([[stat(1)]].map(packSnippetEdgeChunk))
    await expect(consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, vi.fn(async () => {
      throw new Error('relay 503')
    }))).rejects.toThrow('queue down')
  })

  it('drops a corrupt packed chunk and still delivers the others', async () => {
    const { env } = buildEnv(null)
    const parts = [new Uint8Array([1, 2, 3]), await packSnippetEdgeChunk([stat(1)])]
    const delivered: unknown[] = []
    const deliver = vi.fn(async (id: string, chunk: any) => {
      try {
        delivered.push([id, await unpackSnippetEdgeChunk(chunk.snippetEdgeStatsGzipChunk)])
      }
      catch (error) {
        throw new SnippetEdgeCorruptChunkError(String(error))
      }
    })
    await consumeSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, deliver)
    expect(delivered).toEqual([['m1:1', [stat(1)]]])
    expect(env.SNIPPET_EDGE_STATS_REPLAY.send).not.toHaveBeenCalled()
  })

  it('replays a packed message in process', async () => {
    const { env } = buildEnv(null)
    const handler = vi.fn(async () => Response.json({ status: 'ok' }))
    const parts = await Promise.all([[stat(1), stat(2)], [stat(3)]].map(packSnippetEdgeChunk))
    await handleSnippetEdgeStatsMessage(env, 'm1', { snippetEdgeStatsPacked: parts }, handler)
    expect(handler).toHaveBeenCalledTimes(3)
  })
})

describe('snippet fills from KV-served answers', () => {
  const update = (c: any) => setSnippetUpdatesFill(c, 'com.example.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false })
  const fromKv = async (c: any) => {
    markPluginStateServed(c)
    await update(c)
  }
  const CANARY = { ...ENABLED_ENV, PLUGIN_STATE_KV: '25%' }

  it('teaches the KV canary cohort its own answer, purged with the snapshot', async () => {
    const fill = readFill(await fillFrom(CANARY, fromKv))
    expect(fill).toMatchObject({ v: 4, kv: true, ks: 2500 })
    // Bounded by the document freshness window, not the 3600 s default.
    expect(fill.ttl).toBe(30)
    expect(fill.tags.split(',')).toContain('capgo-plugin-state-com.example.app')
    expect(fill.tags.split(',')).toContain('capgo-updates-com.example.app')
  })

  it('keeps the cohorts apart when authoritative is set before 100%', async () => {
    const fill = readFill(await fillFrom({ ...CANARY, PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKv))
    expect(fill).toMatchObject({ v: 4, kv: true, ks: 2500 })
  })

  it('shares KV answers with every device at the normal fill TTL once KV is authoritative at 100%', async () => {
    const fill = readFill(await fillFrom({ ...ENABLED_ENV, PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKv))
    expect(fill.v).toBe(2)
    expect(fill.kv).toBeUndefined()
    expect(fill.ks).toBe(0)
    expect(fill.ttl).toBe(3600)
    expect(fill.tags.split(',')).toContain('capgo-plugin-state-com.example.app')
    expect(fill.tags.split(',')).toContain('capgo-plugin-state-com.example.app:snippet')
    // Respects custom SNIPPET_EDGE_ANSWER_TTL_SECONDS and is not capped by replica lag.
    try {
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_OC', { status: 'lagging', max_lag_seconds: 2400 })
      const customTtl = readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_ANSWER_TTL_SECONDS: '3600', PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, async (c) => {
        markPluginStateServed(c)
        await setSnippetUpdatesFill(c, 'com.example.app', ANSWER, { blockProviderInfraRequests: false, legacyChannelSelfStore: false, replicaSource: 'HYPERDRIVE_CAPGO_READ_OC' })
      }))
      expect(customTtl.ttl).toBe(3600)
    }
    finally {
      resetReplicationLagMemory()
    }
  })

  it('tells the snippet the KV share on database answers', async () => {
    const fill = readFill(await fillFrom(CANARY, update))
    expect(fill).toMatchObject({ v: 2, ks: 2500, ttl: 3600 })
    expect(fill.kv).toBeUndefined()
    expect(fill.tags.split(',')).not.toContain('capgo-plugin-state-com.example.app')
  })
})

describe('snippet invalid version answers', () => {
  const thrown = (fn: () => unknown) => {
    try {
      fn()
    }
    catch (error) {
      return error
    }
    throw new Error('expected a throw')
  }
  const semverError = thrown(() => simpleError('semver_error', 'Native version: x does not follow semver'))
  const readHint = (headers: Headers) => {
    const value = headers.get(SNIPPET_EDGE_INVALID_HEADER)
    return value ? JSON.parse(decodeURIComponent(value)) : null
  }

  it('mark the semver_error 400 with the app purge tag and the global one', async () => {
    const hint = readHint(await fillFrom(ENABLED_ENV, c => setSnippetInvalidVersionHint(c, 'com.edge.app', semverError)))
    expect(hint).toEqual({ v: 1, ttl: 3600, tags: `capgo-updates-com.edge.app,${SNIPPET_EDGE_ANSWERS_TAG}` })
    // The setter's purge (also run on a LIMITED_APPS change) evicts them.
    expect(hint.tags.split(',')).toContain(SETTER_PURGE_TAG)
  })

  it('stay off for other errors, without the switch, and for LIMITED_APPS apps', async () => {
    const otherError = thrown(() => simpleError('missing_device_id', 'Cannot find device_id'))
    expect(readHint(await fillFrom(ENABLED_ENV, c => setSnippetInvalidVersionHint(c, 'com.edge.app', otherError)))).toBeNull()
    expect(readHint(await fillFrom(ENABLED_ENV, c => setSnippetInvalidVersionHint(c, 'com.edge.app', new Error('semver_error'))))).toBeNull()
    expect(readHint(await fillFrom(ENABLED_ENV, c => setSnippetInvalidVersionHint(c, 42, semverError)))).toBeNull()
    expect(readHint(await fillFrom({ CF_CACHE_PURGE_TOKEN: 'token', SNIPPET_EDGE_ANSWER: 'off' }, c => setSnippetInvalidVersionHint(c, 'com.edge.app', semverError)))).toBeNull()
    expect(readHint(await fillFrom({ SNIPPET_EDGE_ANSWER: 'on' }, c => setSnippetInvalidVersionHint(c, 'com.edge.app', semverError)))).toBeNull()
    // Their throttle answers before the parser: the snippet must not answer in its place.
    expect(readHint(await fillFrom({ ...ENABLED_ENV, LIMITED_APPS: JSON.stringify([{ id: 'com.edge.app', ignore: 0.5 }]) }, c => setSnippetInvalidVersionHint(c, 'com.edge.app', semverError)))).toBeNull()
  })

  it('reach the snippet on the /updates 400 the worker answers', async () => {
    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const outer = new Hono()
    outer.route('/updates', app)
    outer.onError(onError('plugin'))
    const body = { app_id: 'com.edge.app', device_id: '00000000-0000-4000-8000-00000000000D', platform: 'android', version_name: 'builtin', version_build: 'yoslock_6.3-signed_debug', plugin_version: '5.8.12', is_emulator: false, is_prod: true }
    const post = (payload: unknown) => outer.request('/updates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
    for (const key of ENV_KEYS)
      vi.stubEnv(key, ENABLED_ENV[key as keyof typeof ENABLED_ENV] ?? '')
    try {
      const response = await post(body)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'semver_error', moreInfo: { version_build: body.version_build } })
      expect(readHint(response.headers)).toMatchObject({ v: 1, ttl: 3600 })
      // Other 400s of the parser are not repeated.
      const missingDevice = await post({ ...body, device_id: undefined })
      expect(missingDevice.status).toBe(400)
      expect(readHint(missingDevice.headers)).toBeNull()
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('snippet v9 offer answers, rollout gates, and offer replay', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  it('keeps SNIPPET_EDGE_OFFER_ANSWER off by default and bounds offer share by SNIPPET_EDGE_ANSWER', async () => {
    const offer = {
      ver: '2.0.0',
      pkg: 'zip' as const,
      key: null,
      prod: true,
      dev: false,
      device: true,
      emulator: false,
      chId: 7,
      chName: 'production',
    }
    const write = (c: any, excludedDevices?: string[]) => setSnippetOfferFill(c, 'com.edge.app', { versionName: '2.0.0', keyId: null, planValidUntil: null }, {
      blockProviderInfraRequests: true,
      legacyChannelSelfStore: false,
      excludedDevices,
      offer,
    })

    // Default (unset) and explicit off emit nothing.
    expect(readFill(await fillFrom(ENABLED_ENV, c => write(c)))).toBeNull()
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_OFFER_ANSWER: 'off' }, c => write(c)))).toBeNull()

    // Explicit percentage bounded by SNIPPET_EDGE_ANSWER, preserving v=9 with pa and xd.
    const fill = readFill(await fillFrom({
      ...ENABLED_ENV,
      SNIPPET_EDGE_ANSWER: '25%',
      SNIPPET_EDGE_OFFER_ANSWER: '80%',
    }, c => write(c, ['00000000-0000-4000-8000-0000000000AA'])))
    expect(fill).toMatchObject({
      v: 9,
      bps: 2500,
      ttl: 60,
      n: '2.0.0',
      pa: PROVIDER_INFRA_ASNS,
      xd: [snippetDeviceHash('com.edge.app', '00000000-0000-4000-8000-0000000000AA')],
      of: { ...offer, bps: 2500 },
    })

    // Skipped for KV canary cohort; keeps full TTL on shared authoritative KV.
    const fromKv = async (c: any) => {
      markPluginStateServed(c)
      await write(c, ['00000000-0000-4000-8000-0000000000AA'])
    }
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_OFFER_ANSWER: 'on', PLUGIN_STATE_KV: '25%' }, fromKv))).toBeNull()
    expect(readFill(await fillFrom({ ...ENABLED_ENV, SNIPPET_EDGE_OFFER_ANSWER: 'on', PLUGIN_STATE_KV: 'on', PLUGIN_STATE_KV_AUTHORITATIVE: 'true' }, fromKv))).toMatchObject({
      v: 9,
      ks: 0,
      ttl: 3600,
      of: { ...offer, bps: 10000 },
    })
  })

  function buildOfferAppDoc(overrides: {
    owner?: Record<string, unknown>
    channel?: Record<string, unknown>
    version?: Record<string, unknown>
    rolloutVersion?: Record<string, unknown>
    overridesMap?: Record<string, number> | null
    manifestIds?: number[]
  } = {}): PluginStateAppDoc {
    return {
      f: 1,
      app_id: 'com.edge.app',
      built_at: Date.now(),
      exists: true,
      owner: {
        owner_org: 'org-1',
        allow_device_custom_id: true,
        block_provider_infra_requests: false,
        expose_metadata: false,
        channel_device_count: 0,
        manifest_bundle_count: 0,
        rollout_channel_count: 0,
        rollout_paused_version_names: [],
        device_data_collection: null,
        ...overrides.owner,
      },
      plan: { has_credits: true, customer_id: null, stripe: null },
      channels: [
        {
          channels: {
            id: 9,
            name: 'production',
            app_id: 'com.edge.app',
            public: true,
            ios: true,
            android: true,
            electron: true,
            allow_device_self_set: true,
            allow_emulator: false,
            allow_device: true,
            allow_dev: false,
            allow_prod: true,
            disable_auto_update: 'none',
            disable_auto_update_under_native: false,
            update_package: 'zip',
            paused_at: null,
            rollout_enabled: false,
            rollout_version: null,
            rollout_id: null,
            rollout_paused_at: null,
            rollout_percentage_bps: 0,
            ...overrides.channel,
          },
          version_ref: 200,
          version: {
            id: 200,
            name: '2.0.0',
            min_update_version: null,
            session_key: null,
            storage_provider: 'r2',
            checksum: 'sum200',
            r2_path: 'orgs/org-1/apps/com.edge.app/2.0.0.zip',
            link: 'https://example.com/release',
            comment: 'notes',
            deleted: false,
            deleted_at: null,
            external_url: null,
            manifest_count: 0,
            key_id: null,
            ...overrides.version,
          },
          rolloutVersion: { id: null, ...overrides.rolloutVersion },
          owner_org: 'org-1',
        },
      ],
      overrides: overrides.overridesMap === undefined ? {} : overrides.overridesMap,
      manifest_ids: overrides.manifestIds,
    }
  }

  async function runStateUpdate(
    doc: PluginStateAppDoc,
    bodyOverrides: Record<string, unknown> = {},
    envOverrides: Record<string, string> = {},
    opts: { servingRegions?: string[], storeOverrides?: Record<string, unknown> } = {},
  ) {
    const { updateWithPG } = await import('../backend/functions/_backend/plugin_runtime/utils/update.ts')
    const env = {
      PLUGIN_STATE_KV: 'on',
      PLUGIN_STATE_KV_AUTHORITATIVE: 'true',
      SNIPPET_EDGE_ANSWER: 'on',
      SNIPPET_EDGE_OFFER_ANSWER: 'on',
      CF_CACHE_PURGE_TOKEN: 'token',
      ...envOverrides,
    }
    for (const key of ENV_KEYS)
      vi.stubEnv(key, env[key as keyof typeof env] ?? '')
    const kvEntries = new Map<string, unknown>()
    const pointerEntries = new Map<string, { f: number, generation: string, kvKey: string }>()
    if (opts.storeOverrides) {
      for (const [logicalKey, value] of Object.entries(opts.storeOverrides)) {
        const kvKey = await pluginStateImmutableKey(logicalKey, '1')
        kvEntries.set(logicalKey, value)
        kvEntries.set(kvKey, value)
        pointerEntries.set(logicalKey, { f: 1, generation: '1', kvKey })
      }
    }
    const store = {
      get: async (key: string) => (kvEntries.has(key) ? kvEntries.get(key) : null),
    } as any
    const pointers = opts.storeOverrides
      ? {
          get: async (key: string) => {
            const pointer = pointerEntries.get(key)
            return pointer ? { json: async () => pointer } : null
          },
        }
      : undefined
    try {
      const app = new Hono()
      app.post('/', async (c) => {
        if (opts.servingRegions)
          c.res.headers.set('X-Serving-Regions', opts.servingRegions.join(','))
        const session = new PluginStateSession(c, store, 'com.edge.app', doc)
        markPluginStateServed(c)
        const { pgSession } = createPluginStateDatabase(c, session)
        return updateWithPG(c, {
          app_id: 'com.edge.app',
          device_id: '00000000-0000-4000-8000-000000000001',
          platform: 'ios',
          version_name: '1.0.0',
          version_build: '1.0.0',
          version_os: '17.0',
          plugin_version: '7.40.0',
          is_emulator: false,
          is_prod: true,
          defaultChannel: 'production',
          ...bodyOverrides,
        } as any, pgSession, {
          status: 'cloud',
          allow_device_custom_id: true,
          block_provider_infra_requests: Boolean(doc.owner?.block_provider_infra_requests),
          device_data_collection: DEFAULT_DEVICE_DATA_COLLECTION,
          cacheHit: true,
        })
      })
      return await app.request('/', { method: 'POST' }, {
        ...env,
        PLUGIN_STATE: store,
        ...(pointers ? { PLUGIN_STATE_POINTERS: pointers } : {}),
      }, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as any)
    }
    finally {
      vi.unstubAllEnvs()
    }
  }

  it('allows 100% unpaused rollouts to set normal up-to-date fills while blocking paused/partial ones', async () => {
    const fullDoc = buildOfferAppDoc({
      owner: { rollout_channel_count: 1, rollout_paused_version_names: [] },
      channel: { rollout_enabled: true, rollout_version: 201, rollout_id: 'r-full', rollout_paused_at: null, rollout_percentage_bps: 10_000 },
      rolloutVersion: { id: 201, name: '2.1.0', r2_path: 'orgs/org-1/2.1.0.zip', checksum: 'sum201', deleted: false, external_url: null, manifest_count: 0, key_id: null, session_key: null, min_update_version: null },
    })
    const upToDateRes = await runStateUpdate(fullDoc, { version_name: '2.1.0' })
    expect(await upToDateRes.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(readFill(upToDateRes.headers)).toMatchObject({ v: 2, e: 'updates', n: '2.1.0' })

    const partialDoc = buildOfferAppDoc({
      owner: { rollout_channel_count: 1, rollout_paused_version_names: [] },
      channel: { rollout_enabled: true, rollout_version: 201, rollout_id: 'r-part', rollout_paused_at: null, rollout_percentage_bps: 5000 },
      rolloutVersion: { id: 201, name: '2.1.0', r2_path: 'orgs/org-1/2.1.0.zip', checksum: 'sum201', deleted: false, external_url: null, manifest_count: 0, key_id: null, session_key: null, min_update_version: null },
    })
    const partialUpToDate = await runStateUpdate(partialDoc, { version_name: '2.1.0' })
    expect(await partialUpToDate.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(readFill(partialUpToDate.headers)).toBeNull()

    const pausedDoc = buildOfferAppDoc({
      owner: { rollout_channel_count: 1, rollout_paused_version_names: ['2.1.0'] },
      channel: { rollout_enabled: true, rollout_version: 201, rollout_id: 'r-paused', rollout_paused_at: null, rollout_percentage_bps: 10_000 },
      rolloutVersion: { id: 201, name: '2.1.0', r2_path: 'orgs/org-1/2.1.0.zip', checksum: 'sum201', deleted: false, external_url: null, manifest_count: 0, key_id: null, session_key: null, min_update_version: null },
    })
    const pausedUpToDate = await runStateUpdate(pausedDoc, { version_name: '2.1.0' })
    expect(readFill(pausedUpToDate.headers)).toBeNull()
  })

  it('emits v9 positive offer fills only when every safety gate and URL check passes', async () => {
    getBundleUrlMock.mockResolvedValue('https://cdn.example.com/bundles/2.0.0.zip')
    const baseDoc = buildOfferAppDoc()
    const okRes = await runStateUpdate(baseDoc)
    expect(await okRes.json()).toMatchObject({ version: '2.0.0', url: 'https://cdn.example.com/bundles/2.0.0.zip' })
    expect(readFill(okRes.headers)).toMatchObject({
      v: 9,
      e: 'updates',
      n: '2.0.0',
      of: {
        ver: '2.0.0',
        pkg: 'zip',
        key: null,
        prod: true,
        dev: false,
        device: true,
        emulator: false,
        chId: 9,
        chName: 'production',
        bps: 10000,
      },
    })

    // Partial unpaused rollouts must never emit v9 positive offer fills.
    const rolloutVersion = { id: 201, name: '2.1.0', r2_path: 'orgs/org-1/2.1.0.zip', checksum: 'sum201', deleted: false, external_url: null, manifest_count: 0, key_id: null, session_key: null, min_update_version: null }
    const partialDoc = buildOfferAppDoc({
      owner: { rollout_channel_count: 1, rollout_paused_version_names: [] },
      channel: { rollout_enabled: true, rollout_version: 201, rollout_id: 'rollout-1', rollout_paused_at: null, rollout_percentage_bps: 5000 },
      rolloutVersion,
    })
    const devId = '00000000-0000-4000-8000-000000000001'
    const partialOffer = await runStateUpdate(partialDoc, { device_id: devId })
    expect(partialOffer.status).toBe(200)
    expect(readFill(partialOffer.headers)).toBeNull()

    // 100% unpaused rollouts remain uniform across devices, so v9 positive offers are emitted.
    const fullDoc = buildOfferAppDoc({
      owner: { rollout_channel_count: 1, rollout_paused_version_names: [] },
      channel: { rollout_enabled: true, rollout_version: 201, rollout_id: 'r-full', rollout_paused_at: null, rollout_percentage_bps: 10_000 },
      rolloutVersion,
    })
    const fullOffer = await runStateUpdate(fullDoc, { device_id: devId })
    expect(fullOffer.status).toBe(200)
    expect(readFill(fullOffer.headers)).toMatchObject({ v: 9, of: { ver: '2.1.0' } })

    // Gate 1: SNIPPET_EDGE_OFFER_ANSWER=off
    const gate1 = await runStateUpdate(baseDoc, {}, { SNIPPET_EDGE_OFFER_ANSWER: 'off' })
    expect(gate1.status).toBe(200)
    expect(await gate1.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate1.headers)).toBeNull()

    // Gate 2: device_id= in bundle URL
    getBundleUrlMock.mockResolvedValueOnce('https://cdn.example.com/bundles/2.0.0.zip?device_id=abc')
    const gate2 = await runStateUpdate(baseDoc)
    expect(gate2.status).toBe(200)
    expect(await gate2.json()).toMatchObject({ version: '2.0.0', url: 'https://cdn.example.com/bundles/2.0.0.zip?device_id=abc' })
    expect(readFill(gate2.headers)).toBeNull()

    // Gate 3: device_id= in manifest download_url
    getManifestUrlMock.mockReturnValueOnce([
      { file_name: 'a.js', file_hash: 'h1', download_url: 'https://cdn.example.com/files/a?device_id=abc' },
    ])
    const deltaDoc = buildOfferAppDoc({
      owner: { manifest_bundle_count: 1 },
      channel: { update_package: 'delta' },
      version: { manifest_count: 1 },
      manifestIds: [200],
    })
    const manifestDoc = { f: 1, built_at: Date.now(), version_id: 200, app_id: 'com.edge.app', deleted: false, entries: [{ file_name: 'a.js', file_hash: 'h1', s3_path: 'a' }], sizes: [] }
    const manifestRes = await runStateUpdate(deltaDoc, {}, {}, { storeOverrides: { 'ps1:m:200': manifestDoc } })
    expect(manifestRes.status).toBe(200)
    expect(await manifestRes.json()).toMatchObject({ version: '2.0.0', manifest: [{ download_url: 'https://cdn.example.com/files/a?device_id=abc' }] })
    expect(readFill(manifestRes.headers)).toBeNull()

    // Gate 4: external_url
    const gate4 = await runStateUpdate(buildOfferAppDoc({ version: { external_url: 'https://ext.example.com/b.zip' } }))
    expect(gate4.status).toBe(200)
    expect(await gate4.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate4.headers)).toBeNull()
    // Gate 5: expose_metadata
    const gate5 = await runStateUpdate(buildOfferAppDoc({ owner: { expose_metadata: true } }))
    expect(gate5.status).toBe(200)
    expect(await gate5.json()).toMatchObject({ version: '2.0.0', link: 'https://example.com/release' })
    expect(readFill(gate5.headers)).toBeNull()
    // Gate 6: disable_auto_update !== 'none' and disable_auto_update_under_native (both return positive 2.0.0 offer without v9 fill)
    const autoUpdateDisabledRes = await runStateUpdate(buildOfferAppDoc({ channel: { disable_auto_update: 'major' } }), { version_build: '2.0.0', version_name: '1.9.0' })
    expect(autoUpdateDisabledRes.status).toBe(200)
    expect(await autoUpdateDisabledRes.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(autoUpdateDisabledRes.headers)).toBeNull()
    const underNativeDisabledRes = await runStateUpdate(buildOfferAppDoc({ channel: { disable_auto_update_under_native: true } }))
    expect(underNativeDisabledRes.status).toBe(200)
    expect(await underNativeDisabledRes.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(underNativeDisabledRes.headers)).toBeNull()
    // Gate 7: channelOverride
    const gate7 = await runStateUpdate(buildOfferAppDoc({ owner: { channel_device_count: 1 }, overridesMap: { [devId]: 9 } }))
    expect(gate7.status).toBe(200)
    expect(await gate7.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate7.headers)).toBeNull()
    // Gate 8: paused rollout versions
    const gate8 = await runStateUpdate(buildOfferAppDoc({ owner: { rollout_paused_version_names: ['2.1.0'] } }))
    expect(gate8.status).toBe(200)
    expect(await gate8.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate8.headers)).toBeNull()
    // Gate 9: SERVING_REGIONS_HEADER present
    const gate9 = await runStateUpdate(baseDoc, {}, {}, { servingRegions: ['EU'] })
    expect(gate9.status).toBe(200)
    expect(await gate9.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate9.headers)).toBeNull()

    // Gate 10: plugins that do not support manifest / Brotli offers
    const gate10 = await runStateUpdate(baseDoc, { plugin_version: '6.20.0' })
    expect(gate10.status).toBe(200)
    expect(await gate10.json()).toMatchObject({ version: '2.0.0' })
    expect(readFill(gate10.headers)).toBeNull()

    // Gate 11: *_from_builtin update_package modes depend on version_build
    for (const pkg of ['zip_from_builtin', 'delta_from_builtin'] as const) {
      const fromBuiltinDoc = buildOfferAppDoc({ channel: { update_package: pkg } })
      const gate11 = await runStateUpdate(fromBuiltinDoc)
      expect(gate11.status).toBe(200)
      expect(await gate11.json()).toMatchObject({ version: '2.0.0' })
      expect(readFill(gate11.headers)).toBeNull()
    }

    // Gate 12: delta manifests larger than SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES skip v9 offers
    const bigEntries = Array.from({ length: SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES + 1 }, (_, i) => ({
      file_name: `f${i}.js`,
      file_hash: `h${i}`,
      s3_path: `f${i}`,
    }))
    getManifestUrlMock.mockReturnValueOnce(
      bigEntries.map(e => ({ file_name: e.file_name, file_hash: e.file_hash, download_url: `https://cdn.example.com/files/${e.s3_path}` })),
    )
    const bigDeltaDoc = buildOfferAppDoc({
      owner: { manifest_bundle_count: 1 },
      channel: { update_package: 'delta' },
      version: { manifest_count: bigEntries.length },
      manifestIds: [200],
    })
    const bigManifestDoc = { f: 1, built_at: Date.now(), version_id: 200, app_id: 'com.edge.app', deleted: false, entries: bigEntries, sizes: [] }
    const gate12 = await runStateUpdate(bigDeltaDoc, {}, {}, { storeOverrides: { 'ps1:m:200': bigManifestDoc } })
    expect(gate12.status).toBe(200)
    expect((await gate12.json() as { manifest?: unknown[] }).manifest?.length).toBe(SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES + 1)
    expect(readFill(gate12.headers)).toBeNull()

    // Real workerd URL builders include device_id= on main (before PR #4591 removes it), so hasDeviceDependentOfferUrl keeps v9 off cleanly.
    const actualDownloadUrl = await vi.importActual<typeof import('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts')>('../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts')
    runtimeKeyOverride.current = 'workerd'
    try {
      getBundleUrlMock.mockImplementationOnce(actualDownloadUrl.getBundleUrl)
      const realZip = await runStateUpdate(baseDoc)
      expect(realZip.status).toBe(200)
      const realZipBody = await realZip.json() as { version?: string, url?: string }
      expect(realZipBody.version).toBe('2.0.0')
      expect(realZipBody.url).toContain('device_id=')
      expect(readFill(realZip.headers)).toBeNull()

      getManifestUrlMock.mockImplementationOnce(actualDownloadUrl.getManifestUrl)
      const realManifest = await runStateUpdate(deltaDoc, {}, {}, { storeOverrides: { 'ps1:m:200': manifestDoc } })
      expect(realManifest.status).toBe(200)
      const realManifestBody = await realManifest.json() as { manifest?: Array<{ download_url?: string }> }
      expect(realManifestBody.manifest?.[0]?.download_url).toContain('device_id=')
      expect(readFill(realManifest.headers)).toBeNull()
    }
    finally {
      runtimeKeyOverride.current = null
    }
  })

  it('decodes, estimates, refuses coalescing, and replays k=offer stats including stale replay checks', async () => {
    const offerStat = { e: 'updates' as const, b: '{}', n: '2.0.0', k: 'offer' as const, ci: 9, cn: 'production' }
    expect(decodeSnippetEdgeStat(encodeStat(offerStat))).toEqual(offerStat)
    expect(decodeSnippetEdgeStat(encodeStat({ ...offerStat, ci: undefined }))).toBeNull()
    expect(decodeSnippetEdgeStat(encodeStat({ ...offerStat, cn: undefined }))).toBeNull()
    expect(decodeSnippetEdgeStat(encodeStat({ ...offerStat, a: 'disableAutoUpdateMetadata' }))).toBeNull()
    expect(decodeSnippetEdgeStat(encodeStat({ ...offerStat, n: 'builtin' }))).toBeNull()

    expect(estimateSnippetEdgeRecordPoints(offerStat)).toBe(4)

    const body = {
      app_id: 'com.edge.app',
      device_id: '00000000-0000-4000-8000-00000000000A',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
    }
    const offerRecords = [
      { ...offerStat, b: JSON.stringify(body), t: Date.now() },
      { ...offerStat, b: JSON.stringify(body), t: Date.now() },
    ]
    expect(coalesceSnippetEdgeLogpushRecords(offerRecords)).toHaveLength(2)

    const request = buildReplayRequest(offerRecords[0]!)
    expect(request.method).toBe('POST')

    const { app } = await import('../backend/functions/_backend/plugin_runtime/plugins/updates.ts')
    const outer = new Hono()
    outer.route('/updates', app)

    createStatsMau.mockClear()
    createStatsVersion.mockClear()
    sendStatsAndDevice.mockClear()
    expect(await replaySnippetEdgeRecords([offerRecords[0]!], req => outer.fetch(req))).toEqual({ replayed: 1, failed: [], rejected: 0 })
    expect(createStatsMau).toHaveBeenCalledWith(expect.anything(), body.device_id.toLowerCase(), 'com.edge.app', 'org-1', 'ios', '1.0.0')
    expect(createStatsVersion).toHaveBeenCalledWith(expect.anything(), '2.0.0', 'com.edge.app', 'get', { id: 9, name: 'production' })
    expect(sendStatsAndDevice).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ device_id: body.device_id.toLowerCase(), app_id: 'com.edge.app' }), [{ action: 'get', versionName: '2.0.0' }], false, expect.anything())

    // Stale replay helper works on offer replay requests too.
    const staleReq = buildReplayRequest({ ...offerStat, b: JSON.stringify(body), t: Date.now() - 11 * 60_000 })
    expect(isStaleSnippetEdgeReplay({ req: { raw: staleReq } } as any)).toBe(true)
  })
})
