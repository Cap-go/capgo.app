import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Miniflare, Response as MiniflareResponse } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')
const SNIPPET_BUNDLE = readFileSync(resolve(ROOT, 'cloudflare_workers/snippet/index.min.js'), 'utf8')

type UpstreamHandler = (url: URL, method: string, bodyText: string) => MiniflareResponse | Promise<MiniflareResponse>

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
    expect(upstreamCalls[0].url).toBe('https://api.capgo.app/stats')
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

  it('sends custom-domain /files to the files-routed host with method, query and body intact', async () => {
    const path = '/files/read/attachments/orgs/org-1/apps/com.workerd.files/1.0.0/www%2Fmain.js?key=abc&device_id=dev-1&sg=grant%3D1'
    upstreamCalls = []
    let receivedBody = ''
    upstreamHandler = (url, _method, bodyText) => {
      receivedBody = bodyText
      // Like production routing: only Capgo files hosts reach the files worker.
      return new MiniflareResponse('file', { status: /\.capgo\.app$/.test(url.hostname) ? 200 : 404 })
    }
    for (const host of ['updates.example.com', 'custom.example.org', 'updater.capgo.com.cn', 'plugin.capgo.app']) {
      const response = await mf.dispatchFetch(`https://${host}${path}`)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('file')
      expect(upstreamCalls.pop()).toEqual({
        url: `https://${host === 'plugin.capgo.app' ? host : 'plugin.eu.capgo.app'}${path}`,
        method: 'GET',
        forwardHeader: '1',
      })
    }

    const upload = await mf.dispatchFetch('https://custom.example.org/files/upload/attachments/x', { method: 'PATCH', body: 'chunk' })
    expect(upload.status).toBe(200)
    await upload.text()
    expect(receivedBody).toBe('chunk')
    expect(upstreamCalls).toEqual([{ url: 'https://plugin.eu.capgo.app/files/upload/attachments/x', method: 'PATCH', forwardHeader: '1' }])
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
    expect(upstreamCalls[0].url).toBe('https://plugin.capgo.app/updates')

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

  it('passes 5xx responses through directly with the forward header', async () => {
    upstreamCalls = []
    upstreamHandler = () => new MiniflareResponse('Bad Gateway', { status: 502 })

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
    expect(res.status).toBe(502)
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].url).toBe('https://plugin.capgo.app/updates')
    expect(upstreamCalls[0].forwardHeader).toBe('1')
  })

  it('shares cache entries across legacy regional plugin hostnames in minified workerd bundle', async () => {
    upstreamCalls = []
    // HTTP 200 is used because Miniflare's local caches.default stub skips caching 429;
    // production Cloudflare edge Snippets cache 429 as well.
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

    const body = JSON.stringify({
      app_id: 'com.workerd.regional.shared',
      action: 'install',
      device_id: '66666666-6666-4666-8666-666666666666',
      platform: 'android',
    })

    const first = await mf.dispatchFetch('https://plugin.na.capgo.app/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'IAD', asn: 64512 },
    })
    expect(first.status).toBe(200)
    expect(first.headers.get('X-Onprem-Cached')).toBe('false')

    const second = await mf.dispatchFetch('https://plugin.jp.capgo.app/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'NRT', asn: 64512 },
    })
    expect(second.status).toBe(200)
    expect(second.headers.get('X-Onprem-Cached')).toBe('true')
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].url).toBe('https://plugin.na.capgo.app/stats')
  })

  it('shares cache entries across China hosts (updater.capgo.com.cn, api.capgo.com.cn) and plugin.capgo.app in workerd', async () => {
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

    const body = JSON.stringify({
      app_id: 'com.workerd.cn.shared',
      action: 'install',
      device_id: '77777777-7777-4777-8777-777777777777',
      platform: 'ios',
    })

    const first = await mf.dispatchFetch('https://updater.capgo.com.cn/stats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      cf: { colo: 'HKG', asn: 64512 },
    })
    expect(first.status).toBe(200)
    expect(first.headers.get('X-Onprem-Cached')).toBe('false')

    for (const host of ['api.capgo.com.cn', 'plugin.capgo.app']) {
      const hit = await mf.dispatchFetch(`https://${host}/stats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        cf: { colo: 'HKG', asn: 64512 },
      })
      expect(hit.status).toBe(200)
      expect(hit.headers.get('X-Onprem-Cached')).toBe('true')
    }
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].url).toBe('https://updater.capgo.com.cn/stats')
  })

  it('streams a 10,000-file (~2 MB) /updates/manifest_size payload through workerd without corruption', async () => {
    upstreamCalls = []
    let receivedLength = 0
    const manifest = Array.from({ length: 10_000 }, (_, i) => ({
      file_name: `assets/chunk-${String(i).padStart(5, '0')}.js`,
      file_hash: `${String(i).padStart(8, '0')}abcdef0123456789abcdef0123456789abcdef0123456789abcdef01`,
      download_url: `https://plugin.eu.capgo.app/files/read/attachments/orgs/org-1/apps/com.workerd.manifest/delta/file-${i}.js?key=42`,
    }))
    const payload = JSON.stringify({
      app_id: 'com.workerd.manifest',
      device_id: '88888888-8888-4888-8888-888888888888',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
      manifest,
    })
    upstreamHandler = (_url, _method, bodyText) => {
      receivedLength = bodyText.length
      return new MiniflareResponse(JSON.stringify({ totalSize: 999, knownFiles: 10_000, unknownFiles: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const res = await mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ totalSize: 999, knownFiles: 10_000, unknownFiles: 0 })
    expect(upstreamCalls).toHaveLength(1)
    expect(upstreamCalls[0].forwardHeader).toBe('1')
    expect(receivedLength).toBe(payload.length)
  })

  it('allows >3 s streaming /updates/manifest_size uploads and slow /updates responses in workerd', async () => {
    upstreamCalls = []
    let receivedManifestBody = ''
    upstreamHandler = async (url, _method, bodyText) => {
      if (url.pathname === '/updates/manifest_size') {
        receivedManifestBody = bodyText
        return new MiniflareResponse(JSON.stringify({ totalSize: 271_000, knownFiles: 42, unknownFiles: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      await new Promise(resolve => setTimeout(resolve, 3200))
      return new MiniflareResponse(JSON.stringify({ message: 'no_new_version_available' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const basePayload = {
      app_id: 'com.workerd.manifest.slow',
      device_id: '88888888-8888-4888-8888-888888888888',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
    }
    const manifestPayload = JSON.stringify({
      ...basePayload,
      manifest: Array.from({ length: 1000 }, (_, i) => ({
        file_name: `assets/chunk-${String(i).padStart(4, '0')}.js`,
        file_hash: `${String(i).padStart(8, '0')}${'a'.repeat(56)}`,
      })),
    })
    const encoder = new TextEncoder()
    const payloadBytes = encoder.encode(manifestPayload)
    const mid = Math.floor(payloadBytes.byteLength / 2)
    const slowUploadStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(payloadBytes.subarray(0, mid))
        await new Promise(resolve => setTimeout(resolve, 3300))
        controller.enqueue(payloadBytes.subarray(mid))
        controller.close()
      },
    })

    const [slowManifestRes, slowUpdatesRes] = await Promise.all([
      mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: slowUploadStream,
        duplex: 'half',
        cf: { colo: 'CDG', asn: 64512 },
      }),
      mf.dispatchFetch('https://plugin.capgo.app/updates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(basePayload),
        cf: { colo: 'CDG', asn: 64512 },
      }),
    ])

    expect(slowManifestRes.status).toBe(200)
    expect(await slowManifestRes.json()).toEqual({ totalSize: 271_000, knownFiles: 42, unknownFiles: 0 })
    expect(receivedManifestBody).toBe(manifestPayload)

    expect(slowUpdatesRes.status).toBe(200)
    expect(await slowUpdatesRes.json()).toEqual({ message: 'no_new_version_available' })
  })
})

describe('cloudflare snippet enforcing-epoch bundle in real workerd (Miniflare)', () => {
  let mf: Miniflare
  let upstreamCalls: Array<{ url: string, method: string, forwardHeader: string | null }> = []
  let upstreamHandler: UpstreamHandler = () => new MiniflareResponse(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

  beforeAll(async () => {
    const enforcingBundle = execFileSync('bun', ['--eval', `
      const { buildSnippets } = await import('./scripts/snippet/build-snippets.ts')
      const snippets = await buildSnippets({ servingEpoch: 'workerd-epoch-1' })
      const lb = snippets.find(s => s.name === 'plugin_load_balancer')
      if (!lb)
        process.exit(1)
      process.stdout.write(lb.code)
    `], { cwd: ROOT, encoding: 'utf8' })

    mf = new Miniflare({
      workers: [
        {
          config: {
            name: 'snippet-enforcing',
            compatibilityDate: '2025-05-01',
            cache: { enabled: true },
            manifest: {
              mainModule: 'index.mjs',
              modules: {
                'index.mjs': { type: 'esm', contents: enforcingBundle },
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

  it('prevents cross-app serving-policy poisoning when /updates/manifest_size repeats app_id past the 4 KB prefix', async () => {
    upstreamCalls = []
    const victimAppId = 'com.workerd.victim.unrestricted'
    const restrictedAppId = 'com.workerd.attacker.eu'
    const paddingEntries = Array.from({ length: 80 }, (_, i) =>
      `{"file_name":"assets/chunk-${String(i).padStart(4, '0')}.js","file_hash":"${'a'.repeat(64)}"}`,
    ).join(',')
    // Prefix scanner sees victimAppId; worker's JSON.parse keeps last duplicate key (restrictedAppId).
    const craftedManifestSizeBody = `{"app_id":"${victimAppId}","device_id":"99999999-9999-4999-8999-999999999999","platform":"ios","defaultChannel":"production","manifest":[${paddingEntries}],"app_id":"${restrictedAppId}"}`
    expect(Buffer.byteLength(craftedManifestSizeBody, 'utf8')).toBeGreaterThan(4096)

    upstreamHandler = (_url, _method, bodyText) => {
      const parsed = JSON.parse(bodyText) as { app_id?: string }
      if (parsed.app_id === restrictedAppId) {
        return new MiniflareResponse(JSON.stringify({ totalSize: 123, knownFiles: 80, unknownFiles: 0 }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Serving-Regions': 'EU',
            'X-Serving-Policy-Generation': '1',
          },
        })
      }
      return new MiniflareResponse(JSON.stringify({ status: 'ok', app_id: parsed.app_id }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // 1. Send crafted /updates/manifest_size from allowed EU colo (worker responds 200 with EU policy headers).
    const craftedRes = await mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: craftedManifestSizeBody,
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(craftedRes.status).toBe(200)
    expect(upstreamCalls).toHaveLength(1)

    // 2. A normal /updates for the unrelated victim app from JFK must NOT be blocked by edge cache.
    const victimUpdates = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({
        app_id: victimAppId,
        device_id: '99999999-9999-4999-8999-999999999999',
        platform: 'ios',
        defaultChannel: 'production',
        version_name: '1.0.0',
        version_build: '1.0.0',
        plugin_version: '7.40.0',
        is_emulator: false,
        is_prod: true,
      }),
      cf: { colo: 'JFK', asn: 64512 },
    })
    expect(victimUpdates.status).toBe(200)
    expect(await victimUpdates.json()).toEqual({ status: 'ok', app_id: victimAppId })
    expect(upstreamCalls).toHaveLength(2)
  })

  it('enforces a learned serving policy on <= 4 KiB /updates/manifest_size and forwards > 4 KiB bodies untouched without false prefix rejections', async () => {
    upstreamCalls = []
    const restrictedAppId = 'com.workerd.enforced.eu'
    const unrestrictedAppId = 'com.workerd.enforced.global'
    let receivedLength = 0

    upstreamHandler = (url, _method, bodyText) => {
      receivedLength = bodyText.length
      if (url.pathname === '/updates') {
        return new MiniflareResponse(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Serving-Regions': 'EU',
            'X-Serving-Policy-Generation': '2',
          },
        })
      }
      return new MiniflareResponse(JSON.stringify({ totalSize: 456, knownFiles: 10_000, unknownFiles: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // 1. Learn EU-only policy on /updates.
    const learnRes = await mf.dispatchFetch('https://plugin.capgo.app/updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({
        app_id: restrictedAppId,
        device_id: '88888888-8888-4888-8888-888888888888',
        platform: 'ios',
        version_name: '1.0.0',
        version_build: '1.0.0',
        plugin_version: '7.40.0',
        is_emulator: false,
        is_prod: true,
      }),
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(learnRes.status).toBe(200)
    expect(upstreamCalls).toHaveLength(1)

    // 2. Small (<= 4 KiB) /updates/manifest_size from disallowed colo (JFK) is blocked at edge with zero upstream call.
    const smallPayload = JSON.stringify({
      app_id: restrictedAppId,
      device_id: '88888888-8888-4888-8888-888888888888',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
      manifest: [{ file_name: 'index.html', file_hash: 'a'.repeat(64) }],
    })
    expect(Buffer.byteLength(smallPayload, 'utf8')).toBeLessThanOrEqual(4096)

    const blockedSmallRes = await mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: smallPayload,
      cf: { colo: 'JFK', asn: 64512 },
    })
    expect(blockedSmallRes.status).toBe(403)
    expect(await blockedSmallRes.json()).toMatchObject({ error: 'serving_region_blocked' })
    expect(upstreamCalls).toHaveLength(1)

    // 3. > 4 KiB duplicate app_id (restricted app in prefix, unrestricted app at tail) from JFK forwards to worker and returns 200.
    const paddingEntries = Array.from({ length: 80 }, (_, i) =>
      `{"file_name":"assets/chunk-${String(i).padStart(4, '0')}.js","file_hash":"${'a'.repeat(64)}"}`,
    ).join(',')
    const duplicateBody = `{"app_id":"${restrictedAppId}","platform":"ios","manifest":[${paddingEntries}],"app_id":"${unrestrictedAppId}"}`
    expect(Buffer.byteLength(duplicateBody, 'utf8')).toBeGreaterThan(4096)

    const duplicateRes = await mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: duplicateBody,
      cf: { colo: 'JFK', asn: 64512 },
    })
    expect(duplicateRes.status).toBe(200)
    expect(upstreamCalls).toHaveLength(2)
    expect(receivedLength).toBe(duplicateBody.length)

    // 4. Full > 2 MB /updates/manifest_size streams through untouched for allowed colos.
    const manifest = Array.from({ length: 10_000 }, (_, i) => ({
      file_name: `assets/chunk-${String(i).padStart(5, '0')}.js`,
      file_hash: `${String(i).padStart(8, '0')}abcdef0123456789abcdef0123456789abcdef0123456789abcdef01`,
      download_url: `https://plugin.eu.capgo.app/files/read/attachments/orgs/org-1/apps/${restrictedAppId}/delta/file-${i}.js?key=42`,
    }))
    const payload = JSON.stringify({
      app_id: restrictedAppId,
      device_id: '88888888-8888-4888-8888-888888888888',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
      manifest,
    })
    expect(Buffer.byteLength(payload, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)

    const allowedRes = await mf.dispatchFetch('https://plugin.capgo.app/updates/manifest_size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: payload,
      cf: { colo: 'CDG', asn: 64512 },
    })
    expect(allowedRes.status).toBe(200)
    expect(await allowedRes.json()).toEqual({ totalSize: 456, knownFiles: 10_000, unknownFiles: 0 })
    expect(upstreamCalls).toHaveLength(3)
    expect(receivedLength).toBe(payload.length)
  })
})
