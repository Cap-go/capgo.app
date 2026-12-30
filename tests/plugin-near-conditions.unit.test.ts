/** When the near worker must step aside: broken stores, a failing EU worker, and its switch (see plugin-near.unit.test.ts). */
import type { NearHarness, PostOptions } from './fixtures/plugin-near/harness.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import near, { resetNearPauses } from '../cloudflare_workers/plugin/near.ts'
import { APP_ID, appDoc, channelRow, comparable, startNearHarness, updateBody } from './fixtures/plugin-near/harness.ts'

/** An enforcing build, for the near worker imported here; the workerd bundle keeps the committed value. */
vi.mock('../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ servingRegionReaderEpoch: 'test-epoch' }))

const EU_MS = 200
const FAR = { euRequest: EU_MS * 0.75, euResponse: EU_MS * 0.25 }
/** Local runtime overhead allowed on top of today's path. */
const MARGIN_MS = 150

let h: NearHarness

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
  })

  it.each([
    ['fails', { euStatus: 503 }],
    ['throws', { euRequest: 'throw' }],
    ['enforces serving regions', { euHeaders: { 'X-Serving-Regions': 'EU' } }],
  ] as const)('stops answering when the EU worker %s', async (_name, faults) => {
    await h.warm()
    await h.faults(faults)
    await h.post(updateBody()).catch(() => undefined)
    await h.faults({})
    await vi.waitFor(async () => expect((await h.post(updateBody())).source).toBe('eu'))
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
    const sources = async () => Promise.all(devices.map(async device => (await h.post(device)).source))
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

  it('leaves apps throttled by LIMITED_APPS to the EU worker', async () => {
    await h.configure('on', { LIMITED_APPS: JSON.stringify([{ id: APP_ID, ignore: 0.5 }]) })
    await h.publishApp()
    for (let index = 0; index < 4; index++)
      expect((await h.post(updateBody())).source).toBe('eu')
  })
})
