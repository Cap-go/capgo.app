/** When the near worker must step aside: broken stores, a failing EU worker, and its switch (see plugin-near.unit.test.ts). */
import type { NearHarness, PostOptions } from './fixtures/plugin-near/harness.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginStateDeviceKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import near from '../cloudflare_workers/plugin/near.ts'
import { resetNearPauses } from '../cloudflare_workers/plugin/nearAnswer.ts'
import { APP_ID, appDoc, channelRow, comparable, startNearHarness, updateBody } from './fixtures/plugin-near/harness.ts'

/** An enforcing build, for the near worker imported here; the workerd bundle keeps the committed value. */
vi.mock('../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ servingRegionReaderEpoch: 'test-epoch' }))

const EU_MS = 200
const FAR = { euRequest: EU_MS * 0.75, euResponse: EU_MS * 0.25 }
/** Local runtime overhead allowed on top of today's path. */
const MARGIN_MS = 150

const PAUSE_MS = 60_000

let h: NearHarness

/** What the near worker counted, without the sampled matches. */
async function outcomes() {
  const { writes } = await h.report('near')
  return writes.map(write => (write.value as { blobs: string[] }).blobs).filter(([outcome]) => outcome !== 'match')
}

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

describe('bad conditions', () => {
  it.each([
    ['slow KV', { kv: 1500 }], ['hanging KV', { kv: 'hang' }], ['failing KV', { kv: 'throw' }],
    ['slow R2', { r2: 1500 }], ['hanging R2', { r2: 'hang' }], ['failing R2', { r2: 'throw' }],
    ['hanging cache reads', { cacheMatch: 'hang' }], ['failing cache reads', { cacheMatch: 'throw' }],
    ['hanging cache writes', { cachePut: 'hang' }], ['failing cache writes', { cachePut: 'throw' }],
  ] as const)('%s: the device gets the answer of today, on time', async (_name, faults) => {
    await h.faults({ ...FAR, kv: EU_MS * 2, r2: EU_MS * 2, ...faults })
    const answer = await h.post(updateBody())
    expect(answer.source).toBe('eu')
    expect(answer.status).toBe(200)
    expect(answer.ttfbMs).toBeLessThan(EU_MS + MARGIN_MS)
    expect(comparable(answer)).toEqual(comparable(await h.post(updateBody(), { today: true })))
  })

  it('serves a published change as soon as its purge lands', async () => {
    await h.warm()
    await h.publishApp(appDoc({ channels: [channelRow({}, { name: '1.4.0' })] }))
    await h.purge()
    expect((await h.post(updateBody())).text).toContain('"version":"1.4.0"')
    await h.warm()
    expect((await h.post(updateBody())).text).toContain('"version":"1.4.0"')
  })

  it('stops answering for an app once the EU worker says something else', async () => {
    await h.warm()
    // Let the EU worker finish storing its own copy, or it lands after the purge.
    await h.post(updateBody(), { today: true })
    await new Promise(resolve => setTimeout(resolve, 100))
    await h.publishApp(appDoc({ channels: [channelRow({}, { name: '1.4.0' })] }))
    // The purge reached the EU worker's data center only.
    await h.purge(['eu'])
    expect((await h.post(updateBody())).source).toBe('near')
    await vi.waitFor(async () => {
      const next = await h.post(updateBody())
      expect(next.source).toBe('eu')
      expect(next.text).toContain('"version":"1.4.0"')
    })
    expect(await outcomes()).toContainEqual(['differs', 'SYD', APP_ID])

    // The stale copy is gone. After the pause, the first answer is only
    // compared; the next one comes from the new copy.
    await h.later(PAUSE_MS + 1000)
    expect((await h.post(updateBody())).source).toBe('eu')
    await h.warm()
    expect((await h.post(updateBody())).text).toContain('"version":"1.4.0"')
  })

  it('drops the stale override of a device in an app with many overrides', async () => {
    const device = 'dddddddd-1111-4111-8111-111111111111'
    const beta = channelRow({ id: 2, name: 'beta', public: false }, { id: '12', name: '1.2.0' })
    const override = async (channelId: number) => h.publish(await pluginStateDeviceKey(APP_ID, device), { channel_id: channelId })
    // The shared code reads the device in lowercase.
    const body = updateBody({ device_id: device.toUpperCase() })
    await h.publishApp(appDoc({ owner: { channel_device_count: 1 }, channels: [beta, channelRow()], app: { overrides: null } }))
    await override(2)
    await h.warm(body)
    expect((await h.post(body)).text).toContain('"version":"1.2.0"')
    await h.post(body, { today: true })
    await new Promise(resolve => setTimeout(resolve, 100))
    await override(1)
    await h.purge(['eu'])
    await h.post(body)
    await vi.waitFor(async () => expect(await outcomes()).toContainEqual(['differs', 'SYD', APP_ID]))
    await h.later(PAUSE_MS + 1000)
    await h.warm(body)
    expect((await h.post(body)).text).toContain('"version":"1.1.0"')
  })

  it('does not serve an answer that was being built when answers were paused', async () => {
    await h.warm()
    await h.purge()
    await h.faults({ euRequest: 1000, kv: 200, r2: 200 })
    const pending = h.post(updateBody())
    await new Promise(resolve => setTimeout(resolve, 50))
    await h.faults({ euStatus: 503 })
    await h.post(updateBody())
    await h.faults({})
    expect((await pending).source).toBe('eu')
  })

  it('never answers again for an app that keeps differing', async () => {
    await h.warm()
    await h.faults({ euHeaders: { 'X-New-Header': 'only the EU worker sends it' } })
    expect((await h.post(updateBody())).source).toBe('near')
    await vi.waitFor(async () => expect((await outcomes()).length).toBeGreaterThan(0))
    for (let pause = 1; pause <= 3; pause++) {
      await h.later(pause * (PAUSE_MS + 1000))
      for (let index = 0; index < 3; index++) {
        expect((await h.post(updateBody())).source).toBe('eu')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
  })

  it.each([
    ['fails', { euStatus: 503 }],
    ['throws', { euRequest: 'throw' }],
    ['stays silent', { euRequest: 'hang' }],
    ['enforces serving regions', { euHeaders: { 'X-Serving-Regions': 'EU' } }],
    ['no longer reads the plugin state', { euHeaders: { 'X-Plugin-State': '' } }],
  ] as const)('stops answering when the EU worker %s', async (_name, faults) => {
    await h.warm()
    await h.faults(faults)
    await h.post(updateBody()).catch(() => undefined)
    // A silent EU worker is noticed after a while.
    await new Promise(resolve => setTimeout(resolve, 'euRequest' in faults && faults.euRequest === 'hang' ? 700 : 100))
    await h.faults({})
    expect((await h.post(updateBody())).source).toBe('eu')
    // After the pause, one healthy EU answer comes first.
    await h.later(PAUSE_MS + 1000)
    expect((await h.post(updateBody())).source).toBe('eu')
    await h.warm()
  })

  it('counts an EU failure that comes after a near answer', async () => {
    await h.warm()
    // Late enough for the near answer to win.
    await h.faults({ euRequest: EU_MS * 2, euStatus: 503 })
    expect((await h.post(updateBody())).source).toBe('near')
    // The rollout gate reads this.
    await vi.waitFor(async () => expect(await outcomes()).toContainEqual(['eu_failed', 'SYD', APP_ID]), { timeout: 3000 })
  })

  it('is not stopped by another app the EU worker answers without the plugin state', async () => {
    await h.warm()
    // Let the EU answer to the last one be compared first.
    await new Promise(resolve => setTimeout(resolve, 100))
    await h.faults({ euStatus: 200, euHeaders: { 'X-Plugin-State': '' } })
    expect((await h.post(updateBody({ app_id: 'com.example.unpublished' }))).source).toBe('eu')
    await h.faults({})
    expect((await h.post(updateBody())).source).toBe('near')
  })

  it('limits a burst on a cold data center: few reads, every device on time', async () => {
    await h.publishApp(appDoc({ owner: { manifest_bundle_count: 1 } }), 1000)
    await h.faults({ ...FAR, kv: EU_MS * 2, r2: EU_MS * 2 })
    const answers = await Promise.all(Array.from({ length: 40 }, () => h.post(updateBody())))
    expect(answers.every(answer => answer.status === 200 && answer.source === 'eu' && answer.text.includes('chunk-999.js'))).toBe(true)
    expect((await h.report('near')).peak).toBeLessThanOrEqual(8)
    // The slots come back.
    await h.warm()
  })

  it('refuses an IP the EU worker limited', async () => {
    const ip = '198.51.100.9'
    await h.warm()
    expect((await h.post(updateBody(), { ip })).source).toBe('near')
    for (let index = 0; index < 12; index++) {
      const id = `com.example.guess${index}`
      await h.publishApp({ ...appDoc({ app: { exists: false } }), app_id: id })
      await h.post(updateBody({ app_id: id }), { ip })
    }
    const limited = await h.post(updateBody(), { ip })
    expect(limited.status).toBe(429)
    expect(limited.source).toBe('eu')
    // Another device behind another address is not affected.
    expect((await h.post(updateBody())).source).toBe('near')
  })
})

describe('what only passes through', () => {
  it.each([
    ['European data centers', { colo: 'FRA' }],
    ['unknown data centers', { colo: 'ZZZ' }],
    ['browsers (CORS)', { headers: { origin: 'https://example.com' } }],
    ['other endpoints', { path: '/updates/manifest_size' }],
    ['bodies that are too large', { headers: { 'x-large': '1' } }],
  ] as [string, PostOptions][])('%s', async (_name, options) => {
    await h.warm()
    const body = options.headers?.['x-large'] ? updateBody({ custom_id: 'x'.repeat(20_000) }) : updateBody()
    expect((await h.post(body, options)).source).toBe('eu')
  })

  it('an enforcing build answers nothing itself', async () => {
    resetNearPauses()
    const eu = { fetch: vi.fn(async () => new Response('eu')) }
    const store = { get: vi.fn() }
    const request = new Request('https://plugin.capgo.app/updates', { method: 'POST', body: JSON.stringify(updateBody()) })
    Object.defineProperty(request, 'cf', { value: { colo: 'SYD' } })
    const response = await near.fetch(request, { PLUGIN_EU: eu, PLUGIN_STATE: store, PLUGIN_STATE_POINTERS: store, PLUGIN_NEAR_ANSWER: 'on' }, { waitUntil: () => undefined } as never)
    expect(await response.text()).toBe('eu')
    expect(eu.fetch).toHaveBeenCalledExactlyOnceWith(request)
    expect(store.get).not.toHaveBeenCalled()
  })
})

describe('switch', () => {
  afterAll(() => h.configure('on'))

  it('leaves offers to the EU worker once the snippet may answer them', async () => {
    await h.configure('on', { SNIPPET_EDGE_OFFER_ANSWER: 'on' })
    await h.reset()
    await h.publishApp()
    for (let index = 0; index < 4; index++)
      expect((await h.post(updateBody())).source).toBe('eu')
  })

  it.each(['off', '', 'nonsense', '0'])('%j passes everything through without reading anything', async (value) => {
    await h.configure(value)
    await h.reset()
    await h.publishApp()
    for (let index = 0; index < 3; index++)
      expect((await h.post(updateBody())).source).toBe('eu')
    expect((await h.report('near')).calls).toEqual({ eu: 3 })
  })

  it('a share answers the same devices every time', async () => {
    await h.configure('on')
    await h.publishApp()
    await h.warm()
    await h.configure('50%')
    await h.publishApp()
    const devices = Array.from({ length: 30 }, (_, index) => updateBody({ device_id: `44444444-4444-4444-8444-4444444444${String(index).padStart(2, '0')}` }))
    const sources = async () => {
      const found: string[] = []
      for (const device of devices)
        found.push((await h.post(device)).source)
      return found
    }
    await sources()
    await new Promise(resolve => setTimeout(resolve, 200))
    const first = await sources()
    expect(new Set(first)).toEqual(new Set(['near', 'eu']))
    expect(await sources()).toEqual(first)
  })

  it('shadow compares and always serves the EU answer', async () => {
    await h.configure('shadow')
    await h.reset()
    await h.publishApp()
    for (let index = 0; index < 4; index++)
      expect((await h.post(updateBody())).source).toBe('eu')
    expect((await h.report('near')).calls['cache.match']).toBeGreaterThan(0)
  })

  it('shadow can compare a share of devices', async () => {
    await h.configure('shadow:0.01%')
    await h.reset()
    await h.publishApp()
    expect((await h.post(updateBody())).source).toBe('eu')
    expect((await h.report('near')).calls).toEqual({ eu: 1 })
  })

  it('leaves apps throttled by LIMITED_APPS to the EU worker', async () => {
    await h.configure('on', { LIMITED_APPS: JSON.stringify([{ id: APP_ID, ignore: 0.5 }]) })
    await h.publishApp()
    for (let index = 0; index < 4; index++)
      expect((await h.post(updateBody())).source).toBe('eu')
  })
})
