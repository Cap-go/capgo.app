import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { MAX_SNIPPET_BYTES, PLUGIN_SNIPPET_EXTRA_SOURCES } from '../scripts/snippet/catalog.ts'
import { COLO_REGIONS, REGION_COLOS, trustedIngressRegion } from '../supabase/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts'
import { SERVING_REGIONS } from '../supabase/functions/_backend/plugin_runtime/utils/servingRegions.ts'

function memoryCache() {
  const store = new Map<string, Response>()
  return {
    match: vi.fn(async (req: Request | string) => {
      const key = typeof req === 'string' ? req : req.url
      return store.get(key)?.clone()
    }),
    put: vi.fn(async (req: Request | string, res: Response) => {
      const key = typeof req === 'string' ? req : req.url
      store.set(key, res.clone())
    }),
    delete: vi.fn(async (req: Request | string) => store.delete(typeof req === 'string' ? req : req.url)),
  }
}

function makeSnippetRequest(cf: Record<string, unknown> | undefined, appId = 'com.colo.routing.test') {
  const req = new Request('https://plugin.capgo.app/updates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
    body: JSON.stringify({
      app_id: appId,
      device_id: '00000000-0000-4000-8000-000000000001',
      platform: 'ios',
      version_name: '1.0.0',
      version_build: '1.0.0',
      plugin_version: '7.40.0',
      is_emulator: false,
      is_prod: true,
    }),
  })
  if (cf !== undefined)
    Object.defineProperty(req, 'cf', { value: cf })
  return req
}

describe('servingRegionIngress packed colo map', () => {
  it('contains valid, unique 3-letter uppercase IATA codes across all 9 regions', () => {
    expect(Object.keys(REGION_COLOS).sort()).toEqual([...SERVING_REGIONS].sort())

    const seen = new Map<string, string>()
    for (const region of SERVING_REGIONS) {
      const packed = REGION_COLOS[region]
      expect(packed.length % 3).toBe(0)
      expect(packed.length).toBeGreaterThan(0)
      for (let i = 0; i < packed.length; i += 3) {
        const code = packed.slice(i, i + 3)
        expect(code).toMatch(/^[A-Z]{3}$/)
        expect(seen.has(code), `duplicate colo ${code} in ${region} and ${seen.get(code)}`).toBe(false)
        seen.set(code, region)
        expect(trustedIngressRegion(code)).toBe(region)
      }
    }
    expect(Object.keys(COLO_REGIONS).length).toBe(seen.size)
  })

  it('includes newly added active Cloudflare PoPs and fixed regional mappings', () => {
    // Active Cloudflare PoPs added from live audit
    expect(trustedIngressRegion('JAI')).toBe('AS_INDIA')
    expect(trustedIngressRegion('MTY')).toBe('NA')
    expect(trustedIngressRegion('PRN')).toBe('EU')
    expect(trustedIngressRegion('TEZ')).toBe('AS_INDIA')
    expect(trustedIngressRegion('WUH')).toBe('HK')

    // Corrected regional assignments
    expect(trustedIngressRegion('GUM')).toBe('AS_JAPAN')
    expect(trustedIngressRegion('EVN')).toBe('ME')
    expect(trustedIngressRegion('GYD')).toBe('ME')
    expect(trustedIngressRegion('LLK')).toBe('ME')
    expect(trustedIngressRegion('PTY')).toBe('NA')
    expect(trustedIngressRegion('SAP')).toBe('NA')
    expect(trustedIngressRegion('SJO')).toBe('NA')
    expect(trustedIngressRegion('TGU')).toBe('NA')
  })

  it('rejects unknown, non-string, and Object.prototype keys', () => {
    for (const value of [undefined, null, '', 'ZZZ', 'cdg', 'CD', 'CDGG', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])
      expect(trustedIngressRegion(value)).toBeUndefined()
  })
})

describe('snippet unknown-colo geographic routing fallback', () => {
  beforeEach(() => {
    vi.stubGlobal('caches', { default: memoryCache() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['Tokyo area', { colo: 'NEW', latitude: '35.68', longitude: '139.65' }, 'https://plugin.jp.capgo.app/updates'],
    ['Sydney area', { colo: 'NEW', latitude: '-33.86', longitude: '151.21' }, 'https://plugin.oc.capgo.app/updates'],
    ['Across antimeridian (Samoa -> Oceania)', { colo: 'NEW', latitude: '-13.83', longitude: '-171.76' }, 'https://plugin.oc.capgo.app/updates'],
    ['US West Coast -> NA', { colo: 'NEW', latitude: '37.77', longitude: '-122.42' }, 'https://plugin.na.capgo.app/updates'],
    ['Buenos Aires -> SA', { colo: 'NEW', latitude: '-34.60', longitude: '-58.38' }, 'https://plugin.sa.capgo.app/updates'],
    ['Bengaluru -> AS_INDIA', { colo: 'NEW', latitude: '12.97', longitude: '77.59' }, 'https://plugin.as.capgo.app/updates'],
    ['Singapore -> HK', { colo: 'NEW', latitude: '1.35', longitude: '103.82' }, 'https://plugin.hk.capgo.app/updates'],
    ['Cape Town -> AF', { colo: 'NEW', latitude: '-33.92', longitude: '18.42' }, 'https://plugin.af.capgo.app/updates'],
    ['Dubai -> ME', { colo: 'NEW', latitude: '25.20', longitude: '55.27' }, 'https://plugin.me.capgo.app/updates'],
    ['Paris -> EU', { colo: 'NEW', latitude: '48.85', longitude: '2.35' }, 'https://plugin.eu.capgo.app/updates'],
  ])('routes unknown colo by nearest hub coordinates (%s)', async (_label, cf, expectedUrl) => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    const response = await snippet.fetch(makeSnippetRequest(cf))
    expect(response.status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([expectedUrl])
  })

  it.each([
    ['NA', 'https://plugin.na.capgo.app/updates'],
    ['SA', 'https://plugin.sa.capgo.app/updates'],
    ['OC', 'https://plugin.oc.capgo.app/updates'],
    ['AF', 'https://plugin.af.capgo.app/updates'],
    ['AS', 'https://plugin.as.capgo.app/updates'],
    ['EU', 'https://plugin.eu.capgo.app/updates'],
    ['T1', 'https://plugin.eu.capgo.app/updates'],
    ['AN', 'https://plugin.eu.capgo.app/updates'],
  ])('falls back to cf.continent=%s when coordinates are missing or invalid', async (continent, expectedUrl) => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    const response = await snippet.fetch(makeSnippetRequest({ colo: 'NEW', latitude: '', longitude: '', continent }))
    expect(response.status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([expectedUrl])
  })

  it('ignores Null Island (0, 0) and out-of-range coordinates and uses continent or EU default', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)

    await snippet.fetch(makeSnippetRequest({ colo: 'NEW', latitude: '0', longitude: '0', continent: 'NA' }))
    await snippet.fetch(makeSnippetRequest({ colo: 'NEW', latitude: '999', longitude: '0' }))
    await snippet.fetch(makeSnippetRequest({ colo: 'NEW' }))

    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://plugin.na.capgo.app/updates',
      'https://plugin.eu.capgo.app/updates',
      'https://plugin.eu.capgo.app/updates',
    ])
  })

  it('prefers the exact COLO_REGIONS mapping over cf coordinates for known colos', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)

    // Known EU colo (CDG) with Tokyo client coordinates (e.g. VPN) still routes to EU.
    const response = await snippet.fetch(makeSnippetRequest({ colo: 'CDG', latitude: '35.68', longitude: '139.65', continent: 'AS' }))
    expect(response.status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.eu.capgo.app/updates'])
  })
})

describe('built snippet with active servingRegionReaderEpoch', () => {
  const root = resolve(import.meta.dirname, '..')
  let tempDir = ''
  let builtEpochSnippet: { fetch: (request: Request) => Promise<Response> }
  let builtCode = ''

  beforeEach(() => {
    vi.stubGlobal('caches', { default: memoryCache() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stays under the 32 KiB limit, fails closed for unknown colos, and preserves restricted fallback order', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'capgo-snippet-epoch-'))
    try {
      builtCode = execFileSync('bun', ['--eval', `
        const result = await Bun.build({
          entrypoints: [${JSON.stringify(resolve(root, 'cloudflare_workers/snippet/index.js'))}],
          minify: true,
          target: 'browser',
          format: 'esm',
          drop: ['console'],
          define: {
            __CAPGO_SNIPPET_SERVING_EPOCH__: JSON.stringify('test-epoch-1'),
          },
        })
        if (!result.success) {
          console.error(result.logs)
          process.exit(1)
        }
        process.stdout.write(await result.outputs[0].text())
      `], { cwd: root, encoding: 'utf8' })

      const bytes = Buffer.byteLength(builtCode, 'utf8')
      expect(bytes).toBeGreaterThan(0)
      expect(bytes).toBeLessThan(MAX_SNIPPET_BYTES)

      const modulePath = join(tempDir, 'snippet-epoch.mjs')
      writeFileSync(modulePath, builtCode)
      builtEpochSnippet = (await import(pathToFileURL(modulePath).href)).default

      // 1. Learn a restricted EU-only serving policy from an allowed CDG response.
      const learnFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Serving-Regions': 'EU',
          'X-Serving-Policy-Generation': '1',
        },
      }))
      vi.stubGlobal('fetch', learnFetcher)

      const firstRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.eu'))
      expect(firstRes.status).toBe(200)
      expect(learnFetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.eu.capgo.app/updates'])

      // 2. Unknown colo must still fail closed (403, zero worker fetches), even with EU coordinates.
      const blockedFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
      vi.stubGlobal('fetch', blockedFetcher)

      const unknownRes = await builtEpochSnippet.fetch(makeSnippetRequest(
        { colo: 'NEW', latitude: '48.85', longitude: '2.35', continent: 'EU' },
        'com.colo.restricted.eu',
      ))
      expect(unknownRes.status).toBe(403)
      expect(await unknownRes.json()).toMatchObject({ error: 'serving_region_blocked' })

      const disallowedRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'JFK' }, 'com.colo.restricted.eu'))
      expect(disallowedRes.status).toBe(403)
      expect(await disallowedRes.json()).toMatchObject({ error: 'serving_region_blocked' })
      expect(blockedFetcher).not.toHaveBeenCalled()

      // 3. Allowed CDG request still forwards to EU.
      const allowedRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.eu'))
      expect(allowedRes.status).toBe(200)
      expect(blockedFetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.eu.capgo.app/updates'])

      // 4. Restricted fallback priority preserves historical WORKER_URL order (eu -> af -> me, not eu -> hk -> af).
      const multiLearnFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Serving-Regions': 'HK,ME,AF,EU',
          'X-Serving-Policy-Generation': '1',
        },
      }))
      vi.stubGlobal('fetch', multiLearnFetcher)
      const learnMulti = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.order'))
      expect(learnMulti.status).toBe(200)

      const failingFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('down', { status: 500 }))
      vi.stubGlobal('fetch', failingFetcher)
      const fallbackRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.order'))
      expect(fallbackRes.status).toBe(503)
      expect(failingFetcher.mock.calls.map(([url]) => String(url))).toEqual([
        'https://plugin.eu.capgo.app/updates',
        'https://plugin.af.capgo.app/updates',
        'https://plugin.me.capgo.app/updates',
      ])
    }
    finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('hashes plugin_load_balancer serving-region sources consistently across build scripts', () => {
    const output = execFileSync('bun', ['--eval', `
      const { buildSnippets } = await import('./scripts/snippet/build-snippets.ts')
      const snippets = await buildSnippets()
      const lb = snippets.find(s => s.name === 'plugin_load_balancer')
      process.stdout.write(lb?.code.split('\\n')[0] ?? '')
    `], { cwd: root, encoding: 'utf8' })

    const expected = createHash('sha256')
    for (const rel of ['cloudflare_workers/snippet/index.js', ...PLUGIN_SNIPPET_EXTRA_SOURCES]) {
      const full = resolve(root, rel)
      expected.update(full.slice(root.length))
      expected.update('\0')
      expected.update(readFileSync(full))
      expected.update('\0')
    }
    const digest = expected.digest('hex')
    expect(output).toBe(`// plugin_load_balancer source:${digest}`)

    const builtHeader = readFileSync(resolve(root, 'cloudflare_workers/snippet/index.min.js'), 'utf8').split('\n')[0]
    expect(builtHeader).toContain(`source:${digest.slice(0, 12)}`)
  })
})
