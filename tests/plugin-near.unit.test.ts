/**
 * The near worker (cloudflare_workers/plugin/near.ts) and the EU plugin worker,
 * both real, in workerd (Miniflare). Only distance is simulated: delays in
 * front of KV, R2, the Cache API and the way to the EU worker.
 */
import type { NearHarness } from './fixtures/plugin-near/harness.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkerConfig } from '../scripts/lib/cloudflare-config.ts'
import { appDoc, channelRow, comparable, DEVICE_ID, startNearHarness, updateBody } from './fixtures/plugin-near/harness.ts'

const EU_MS = 200
const FAR = { euRequest: EU_MS * 0.75, euResponse: EU_MS * 0.25 }
/** Local runtime overhead allowed on top of today's path. */
const MARGIN_MS = 150

let h: NearHarness

const euRequests = async () => (await h.report('eu')).writes.filter(write => write.binding === 'request').length

beforeAll(async () => {
  h = await startNearHarness()
}, 60_000)
afterAll(async () => {
  await h?.dispose()
})
beforeEach(async () => {
  await h.reset()
  await h.publishApp()
})

describe('near answers', () => {
  const override = { [DEVICE_ID]: 2 }
  const beta = channelRow({ id: 2, name: 'beta', public: false }, { id: '11', name: '1.2.0' })
  const cases: { name: string, doc?: Parameters<typeof appDoc>[0], files?: number, body?: Record<string, unknown>, path?: string, source: 'near' | 'eu', contains: string }[] = [
    { name: 'zip offer', source: 'near', contains: '"version":"1.1.0"' },
    { name: 'zip offer on /plugin/updates', path: '/plugin/updates', source: 'near', contains: '"version":"1.1.0"' },
    { name: 'manifest offer', doc: { owner: { manifest_bundle_count: 1 } }, files: 3, source: 'near', contains: 'chunk-2.js' },
    { name: 'manifest offer of 5,000 files', doc: { owner: { manifest_bundle_count: 1 } }, files: 5000, source: 'near', contains: 'chunk-4999.js' },
    { name: 'link and comment', doc: { owner: { expose_metadata: true }, channels: [channelRow({}, { link: 'https://example.com', comment: 'notes é' })] }, source: 'near', contains: 'notes é' },
    { name: 'overridden device', doc: { owner: { channel_device_count: 1 }, overrides: override, channels: [beta, channelRow()] }, source: 'near', contains: '"version":"1.2.0"' },
    { name: 'overridden device already up to date', doc: { owner: { channel_device_count: 1 }, overrides: override, channels: [beta, channelRow()] }, body: { version_name: '1.2.0' }, source: 'near', contains: 'no_new_version_available' },
    { name: 'partial rollout, up to date', doc: { owner: { rollout_channel_count: 1 }, channels: [{ ...channelRow({ rollout_version: 12, rollout_enabled: true, rollout_percentage_bps: 5000 }), rolloutVersion: { ...channelRow().version, id: '12', name: '1.3.0' } }] }, body: { version_name: '1.3.0' }, source: 'near', contains: 'no_new_version_available' },
    { name: 'platform disabled', doc: { channels: [channelRow({ ios: false, public: true })] }, body: { defaultChannel: 'production' }, source: 'near', contains: 'no_channel' },
    { name: 'paused channel', doc: { channels: [channelRow({ paused_at: '2026-12-01T00:00:00.000Z' })] }, source: 'near', contains: 'channel_paused' },
    { name: 'development build refused', doc: { channels: [channelRow({ allow_dev: false })] }, body: { is_prod: false }, source: 'near', contains: 'disable_dev_build' },
    { name: 'encryption key mismatch', doc: { channels: [channelRow({}, { key_id: 'aaaaaaaaaaaaaaaaaaaa' })] }, body: { key_id: 'bbbbbbbbbbbbbbbbbbbb', plugin_version: '8.41.0' }, source: 'near', contains: 'key_id_mismatch' },
    { name: 'restricted regions while nothing enforces them', doc: { owner: { serving_regions: ['EU'], serving_region_mode: 'block' } }, source: 'near', contains: '"version":"1.1.0"' },
    { name: 'uppercase device id', body: { device_id: DEVICE_ID.replace('1111', 'ABCD') }, source: 'near', contains: '"version":"1.1.0"' },
    // Answers the snippet learns: the EU worker keeps giving them, with their fill.
    { name: 'up to date', body: { version_name: '1.1.0' }, source: 'eu', contains: 'no_new_version_available' },
    { name: 'blocked major update', doc: { channels: [channelRow({ disable_auto_update: 'major' }, { name: '2.0.0' })] }, source: 'eu', contains: 'disable_auto_update_to_major' },
    // Decisions of the EU worker.
    { name: 'cancelled plan', doc: { app: { plan: { has_credits: false, customer_id: 'cus_example', stripe: null } } }, source: 'eu', contains: 'on_premise_app' },
    { name: 'deleted app', doc: { app: { exists: false } }, source: 'eu', contains: 'on_premise_app' },
    { name: 'plugin with a channel stored in KV', body: { plugin_version: '7.30.0' }, source: 'eu', contains: '"version":"1.1.0"' },
    { name: 'invalid body', body: { platform: 'windows' }, source: 'eu', contains: 'error' },
    { name: 'invalid native version', body: { version_build: 'not a version' }, source: 'eu', contains: 'semver' },
  ]

  it.each(cases)('$name: $source, byte for byte the answer of today', async ({ doc, files, body, path, source, contains }) => {
    if (doc)
      await h.publishApp(appDoc(doc), files)
    await h.purge()
    const request = updateBody(body)
    if (source === 'near')
      await h.warm(request, { path })
    else
      await Promise.all([h.post(request, { path }), h.post(request, { path })])
    const [answer, today] = [await h.post(request, { path }), await h.post(request, { path, today: true })]
    expect(answer.source).toBe(source)
    expect(answer.text).toContain(contains)
    // Rate limit times move with the clock.
    if (answer.status !== 429)
      expect(comparable(answer)).toEqual(comparable(today))
    else
      expect(answer.status).toBe(today.status)
  })

  it('answers the same on the probe host, which no device uses', async () => {
    const probe = { host: 'plugin-near.capgo.app' }
    await h.warm(updateBody(), probe)
    const answer = await h.post(updateBody(), probe)
    expect(answer.source).toBe('near')
    expect(comparable(answer)).toEqual(comparable(await h.post(updateBody(), { ...probe, today: true })))
  })

  it('gives a blocked store reviewer network the answer of today, never the offer', async () => {
    await h.publishApp(appDoc({ owner: { block_provider_infra_requests: true } }))
    await h.warm()
    const request = { asn: 714, ip: '198.51.100.20' }
    const answer = await h.post(updateBody(), request)
    const today = await h.post(updateBody(), { ...request, today: true })
    expect(comparable(answer)).toEqual(comparable(today))
    expect(answer.text).not.toContain('1.1.0')
  })

  it('leaves an app that is not published to the EU worker', async () => {
    const body = updateBody({ app_id: 'com.example.unpublished' })
    const answer = await h.post(body)
    expect(answer.source).toBe('eu')
    expect(answer.status).toBe((await h.post(body, { today: true })).status)
    expect(answer.source).toBe('eu')
  })

  it('answers a warm far device without waiting for the EU worker, and a cold one no later than today', async () => {
    await h.faults({ ...FAR, kv: EU_MS, r2: EU_MS })
    const cold = await h.post(updateBody())
    expect(cold.source).toBe('eu')
    expect(cold.ttfbMs).toBeLessThan(EU_MS + MARGIN_MS)
    // One cold request fills everything: app and manifest documents included.
    await vi.waitFor(async () => expect((await h.report('near')).calls['cache.put']).toBeGreaterThanOrEqual(2), { timeout: 3000 })
    const hit = await h.post(updateBody())
    expect(hit.source).toBe('near')
    expect(hit.ttfbMs).toBeLessThan(EU_MS)
  })

  it('passes the device address, data center and network through to the EU worker', async () => {
    await h.post(updateBody(), { ip: '198.51.100.4', colo: 'NRT', asn: 64500 })
    expect((await h.report('eu')).writes).toContainEqual({ binding: 'request', value: { ip: '198.51.100.4', colo: 'NRT', asn: 64500, url: 'https://plugin.capgo.app/updates' } })
  })
})

describe('recording', () => {
  it('records every request once, in the EU worker, exactly as today', async () => {
    await h.warm()
    // The EU worker remembers devices: each run has its own, compared under one name.
    const collect = async (prefix: string, today: boolean) => {
      for (let index = 0; index < 4; index++)
        expect((await h.post(updateBody({ device_id: `${prefix}-2222-4222-8222-22222222222${index}` }), { today })).source).toBe(today ? 'eu' : 'near')
      // Writes land after the answer.
      await new Promise(resolve => setTimeout(resolve, 200))
      const writes = (await h.report('eu')).writes.map(write => JSON.stringify(write)).filter(write => write.includes(prefix))
      return writes.map(write => write.replaceAll(prefix, 'device')).sort()
    }
    const near = await collect('aaaaaaaa', false)
    // APP_LOG, DEVICE_INFO and DEVICE_USAGE, for each device.
    expect(near).toHaveLength(4 * 3)
    expect(near).toEqual(await collect('bbbbbbbb', true))
    expect((await h.report('near')).writes.filter(write => write.binding !== 'PLUGIN_NEAR_RESULTS')).toEqual([])
  })

  it('passes the test request of the route guard through, and records nothing for it', async () => {
    await h.warm()
    const recorded = async () => (await h.report('eu')).writes.filter(write => write.binding !== 'request').length
    // The writes of the warm-up land after its answer.
    await new Promise(resolve => setTimeout(resolve, 200))
    const before = await recorded()
    const answer = await h.post('{}')
    expect(answer.status).toBe(400)
    expect(answer.headers['x-worker-source']).toMatch(/^capgo_plugin-eu-prod/)
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(await recorded()).toBe(before)
  })

  it('still records a request whose device hung up', async () => {
    await h.warm()
    await h.faults(FAR)
    const before = await euRequests()
    await h.faults({ ...FAR, cacheMatch: 'hang', kv: 'hang', r2: 'hang' })
    const device = 'cccccccc-2222-4222-8222-222222222222'
    await expect(h.post(updateBody({ device_id: device }), { signal: AbortSignal.timeout(50) })).rejects.toThrow()
    // APP_LOG, DEVICE_INFO and DEVICE_USAGE, not only the request.
    await vi.waitFor(async () => expect((await h.report('eu')).writes.filter(write => JSON.stringify(write).includes(device))).toHaveLength(3))
    expect(await euRequests()).toBe(before + 1)
    await h.faults({})
    expect((await h.post(updateBody())).status).toBe(200)
    await vi.waitFor(async () => expect(await euRequests()).toBe(before + 2))
  })
})

describe('near_prod configuration', () => {
  it('moves no traffic when deployed and cannot write anything', async () => {
    const config = await readWorkerConfig('plugin', 'near_prod')
    expect(config.name).toBe('capgo_plugin-near-prod')
    expect(config.routes ?? []).toEqual([])
    expect(config.workers_dev).toBe(false)
    expect(config.placement).toBeUndefined()
    expect(config.services).toEqual([expect.objectContaining({ binding: 'PLUGIN_EU', service: 'capgo_plugin-eu-prod' })])
    expect(config.vars).not.toHaveProperty('PLUGIN_NEAR_ANSWER')
    expect(config.analytics_engine_datasets).toEqual([{ binding: 'PLUGIN_NEAR_RESULTS', dataset: 'plugin_near_results' }])
    for (const kind of ['hyperdrive', 'd1_databases'] as const)
      expect(config[kind] ?? []).toEqual([])
    expect(config.queues?.consumers ?? []).toEqual([])
    const eu = await readWorkerConfig('plugin', 'prod_eu')
    expect(config.kv_namespaces).toEqual(eu.kv_namespaces?.filter(({ binding }) => binding === 'PLUGIN_STATE'))
    expect(config.r2_buckets).toEqual(eu.r2_buckets?.filter(({ binding }) => binding === 'PLUGIN_STATE_POINTERS'))
    // The answers build their URLs from these.
    for (const name of ['FILES_BANDWIDTH_ZONE_TAGS', 'PLUGIN_FILE_DOWNLOAD_BASE_URL'])
      expect(config.vars?.[name]).toBe(eu.vars?.[name])
  })
})
