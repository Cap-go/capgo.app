import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Miniflare, Response as MiniflareResponse } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')
const SNIPPET_BUNDLE = readFileSync(resolve(ROOT, 'cloudflare_workers/snippet/index.min.js'), 'utf8')

type UpstreamHandler = (url: URL, method: string, bodyText: string) => MiniflareResponse

describe('cloudflare snippet minified bundle in real workerd (Miniflare)', () => {
  let mf: Miniflare
  let upstreamCalls: Array<{ url: string, method: string, forwardHeader: string | null }> = []
  let upstreamHandler: UpstreamHandler = () => new MiniflareResponse(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  beforeAll(async () => {
    mf = new Miniflare({
      workers: [
        {
          config: {
            name: 'snippet',
            compatibilityDate: '2025-05-01',
            cache: { enabled: true },
            manifest: {
              mainModule: 'index.mjs',
              modules: {
                'index.mjs': { type: 'esm', contents: SNIPPET_BUNDLE },
              },
            },
          },
          dev: {
            cacheAPI: true,
            outboundService: {
              type: 'fetcher',
              async handler(request) {
                const url = new URL(request.url)
                upstreamCalls.push({
                  url: request.url,
                  method: request.method,
                  forwardHeader: request.headers.get('x-capgo-snippet-forward'),
                })
                const bodyText = await request.text()
                return upstreamHandler(url, request.method, bodyText)
              },
            },
          },
        },
      ],
    })
    await mf.ready
  })

  afterAll(async () => {
    await mf?.dispose()
  })

  it('caches /stats { isOnprem: true } in workerd caches.default and shares cache across api.capgo.app and plugin.capgo.app', async () => {
    upstreamCalls = []
    upstreamHandler = () => new MiniflareResponse(JSON.stringify({
      isOnprem: true,
      message: 'On-premise app detected',
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
        'Retry-After': '300',
      },
    })

    const payload = JSON.stringify({
      app_id: 'com.workerd.onprem.shared',
      action: 'install',
      device_id: '11111111-1111-4111-8111-111111111111',
      platform: 'ios',
    })

    const first = await mf.dispatchFetch('https://api.capgo.app/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(first.status).toBe(200)
    expect(first.headers.get('X-Onprem-Cached')).toBe('false')
    expect(first.headers.get('X-Onprem-App-Id')).toBe('com.workerd.onprem.shared')
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].url).toBe('https://plugin.eu.capgo.app/stats')
    expect(upstreamCalls[0].forwardHeader).toBe('1')

    // Second request on plugin.capgo.app hits the shared normalized cache key in workerd caches.default.
    const second = await mf.dispatchFetch('https://plugin.capgo.app/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(second.status).toBe(200)
    expect(second.headers.get('X-Onprem-Cached')).toBe('true')
    expect(await second.json()).toMatchObject({ isOnprem: true })
    expect(upstreamCalls).toHaveLength(1)
  })

  it('decorates and preserves 429 on_premise_app and need_plan_upgrade responses with Retry-After headers', async () => {
    upstreamCalls = []
    upstreamHandler = () => new MiniflareResponse(JSON.stringify({
      error: 'on_premise_app',
      message: 'On-premise app detected',
    }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
        'Retry-After': '300',
      },
    })

    const onpremRes = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: 'com.workerd.onprem.updates',
        device_id: '22222222-2222-4222-8222-222222222222',
        platform: 'android',
        version_build: '1.2.3',
      }),
      cf: { colo: 'IAD', asn: 64512 },
    })
    expect(onpremRes.status).toBe(429)
    expect(onpremRes.headers.get('X-Onprem-Cached')).toBe('false')
    expect(onpremRes.headers.get('X-Onprem-App-Id')).toBe('com.workerd.onprem.updates')
    expect(onpremRes.headers.get('Retry-After')).toBe('300')
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].url).toBe('https://plugin.na.capgo.app/updates')

    upstreamCalls = []
    upstreamHandler = () => new MiniflareResponse(JSON.stringify({
      error: 'need_plan_upgrade',
      message: 'Plan upgrade required',
    }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=180',
        'Retry-After': '180',
      },
    })

    const planRes = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: 'com.workerd.plan.upgrade',
        device_id: '22222222-2222-4222-8222-222222222222',
        platform: 'android',
        version_build: '1.2.3',
      }),
      cf: { colo: 'IAD', asn: 64512 },
    })
    expect(planRes.status).toBe(429)
    expect(planRes.headers.get('X-Plan-Upgrade-Cached')).toBe('false')
    expect(planRes.headers.get('X-Plan-Upgrade-App-Id')).toBe('com.workerd.plan.upgrade')
    expect(planRes.headers.get('Retry-After')).toBe('180')
    expect(await planRes.json()).toMatchObject({ error: 'need_plan_upgrade' })
    expect(upstreamCalls).toHaveLength(1)
  })

  it('fails over cleanly from an unhealthy primary regional worker to the secondary within the 5-subrequest budget', async () => {
    upstreamCalls = []
    let failedOrigin = ''
    upstreamHandler = (url) => {
      if (!failedOrigin) {
        failedOrigin = url.origin
        return new MiniflareResponse('Bad Gateway', { status: 502 })
      }
      if (url.origin === failedOrigin) {
        return new MiniflareResponse('Still Bad Gateway', { status: 502 })
      }
      return new MiniflareResponse(JSON.stringify({ version: '1.0.1', url: 'https://files.capgo.app/bundle.zip' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const body = JSON.stringify({
      app_id: 'com.workerd.failover.app',
      device_id: '55555555-5555-4555-8555-555555555555',
      platform: 'ios',
      version_build: '1.0.0',
    })

    const res = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'NRT', asn: 64512 },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ version: '1.0.1' })
    expect(upstreamCalls).toHaveLength(2)
    expect(upstreamCalls[0].url).toBe('https://plugin.jp.capgo.app/updates')
    expect(upstreamCalls[1].url).toBe('https://plugin.hk.capgo.app/updates')
    expect(upstreamCalls.every(call => call.forwardHeader === '1')).toBe(true)
  })

  it('routes newly added colos and falls back to nearest hub coordinates for unknown colos in minified workerd bundle', async () => {
    upstreamCalls = []
    upstreamHandler = () => new MiniflareResponse(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })

    const body = JSON.stringify({
      app_id: 'com.workerd.colo.routing',
      device_id: '66666666-6666-4666-8666-666666666666',
      platform: 'android',
      version_build: '1.0.0',
    })

    const resKnown = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'JAI', asn: 64512 },
    })
    expect(resKnown.status).toBe(200)

    const resUnknown = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'ZZZ', latitude: '-33.86', longitude: '151.21', asn: 64512 },
    })
    expect(resUnknown.status).toBe(200)

    expect(upstreamCalls.map(call => call.url)).toEqual([
      'https://plugin.as.capgo.app/updates',
      'https://plugin.oc.capgo.app/updates',
    ])
  })
})
