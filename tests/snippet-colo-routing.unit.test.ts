import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { MAX_SNIPPET_BYTES, PLUGIN_SNIPPET_EXTRA_SOURCES } from '../scripts/snippet/catalog.ts'
import { COLO_REGIONS, REGION_COLOS, trustedIngressRegion } from '../backend/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts'
import { SERVING_REGIONS } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'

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

describe('snippet single-EU pass-through routing', () => {
  beforeEach(() => {
    vi.stubGlobal('caches', { default: memoryCache() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('forwards unrestricted cache misses directly to the request URL with the forward header', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)

    for (const cf of [
      { colo: 'NRT', latitude: '35.68', longitude: '139.65' },
      { colo: 'SYD', latitude: '-33.86', longitude: '151.21' },
      { colo: 'NEW', latitude: '', longitude: '', continent: 'NA' },
      { colo: 'NEW' },
      { colo: 'CDG', continent: 'EU' },
    ]) {
      const response = await snippet.fetch(makeSnippetRequest(cf))
      expect(response.status).toBe(200)
    }

    expect(fetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))).toEqual([
      'https://plugin.capgo.app/updates',
      'https://plugin.capgo.app/updates',
      'https://plugin.capgo.app/updates',
      'https://plugin.capgo.app/updates',
      'https://plugin.capgo.app/updates',
    ])
    for (const [input, init] of fetcher.mock.calls) {
      const headers = input instanceof Request ? input.headers : new Headers(init?.headers)
      expect(headers.get('x-capgo-snippet-forward')).toBe('1')
    }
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

  it('stays under the 32 KiB limit, fails closed for unknown colos, and forwards allowed requests directly', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'capgo-snippet-epoch-'))
    try {
      builtCode = execFileSync('bun', ['--eval', `
        const { buildSnippets } = await import('./scripts/snippet/build-snippets.ts')
        const snippets = await buildSnippets({ servingEpoch: 'test-epoch-1' })
        const lb = snippets.find(s => s.name === 'plugin_load_balancer')
        if (!lb)
          process.exit(1)
        process.stdout.write(lb.code)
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
      expect(learnFetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))).toEqual(['https://plugin.capgo.app/updates'])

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

      // 3. Allowed CDG request still forwards once to the request URL.
      const allowedRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.eu'))
      expect(allowedRes.status).toBe(200)
      expect(blockedFetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))).toEqual(['https://plugin.capgo.app/updates'])

      // 4. Upstream 5xx is returned as-is without retries or circuit breakers.
      const failingFetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('down', { status: 502 }))
      vi.stubGlobal('fetch', failingFetcher)
      const failRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'CDG' }, 'com.colo.restricted.eu'))
      expect(failRes.status).toBe(502)
      expect(failingFetcher).toHaveBeenCalledTimes(1)

      // 5. Small (<= 4 KiB) /updates/manifest_size uses full JSON.parse and enforces
      // stored serving policies at the edge; > 4 KiB payloads skip JSON.parse and
      // forward untouched to the worker for authoritative enforcement.
      const makeManifestReq = (path: string, colo: string, bodyText: string) => {
        const req = new Request(`https://plugin.capgo.app${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
          body: bodyText,
        })
        Object.defineProperty(req, 'cf', { value: { colo } })
        return req
      }

      const smallManifestPayload = JSON.stringify({
        app_id: 'com.colo.restricted.eu',
        device_id: '00000000-0000-4000-8000-000000000001',
        platform: 'ios',
        version_name: '1.0.0',
        version_build: '1.0.0',
        plugin_version: '7.40.0',
        is_emulator: false,
        is_prod: true,
        manifest: [{ file_name: 'index.html', file_hash: 'a'.repeat(64) }],
      })
      expect(Buffer.byteLength(smallManifestPayload, 'utf8')).toBeLessThanOrEqual(4096)

      const manifestBlockedFetcher = vi.fn(async () => Response.json({ ok: true }))
      vi.stubGlobal('fetch', manifestBlockedFetcher)
      const parseSpy = vi.spyOn(JSON, 'parse')
      const deniedSmallManifest = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'JFK', smallManifestPayload))
      expect(deniedSmallManifest.status).toBe(403)
      expect(manifestBlockedFetcher).not.toHaveBeenCalled()

      const deniedSmallAliasManifest = await builtEpochSnippet.fetch(makeManifestReq('/plugin/updates/manifest_size', 'JFK', smallManifestPayload))
      expect(deniedSmallAliasManifest.status).toBe(403)
      expect(manifestBlockedFetcher).not.toHaveBeenCalled()

      const allowedSmallManifest = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'CDG', smallManifestPayload))
      expect(allowedSmallManifest.status).toBe(200)
      expect(manifestBlockedFetcher).toHaveBeenCalledTimes(1)

      const largeManifest = Array.from({ length: 10_000 }, (_, i) => ({
        file_name: `assets/chunk-${String(i).padStart(5, '0')}.js`,
        file_hash: `${String(i).padStart(8, '0')}abcdef0123456789abcdef0123456789abcdef0123456789abcdef01`,
        download_url: `https://plugin.eu.capgo.app/files/read/attachments/orgs/org-1/apps/com.colo.restricted.eu/delta/file-${i}.js?key=42`,
      }))
      const largePayload = JSON.stringify({
        app_id: 'com.colo.restricted.eu',
        device_id: '00000000-0000-4000-8000-000000000001',
        platform: 'ios',
        version_name: '1.0.0',
        version_build: '1.0.0',
        plugin_version: '7.40.0',
        is_emulator: false,
        is_prod: true,
        manifest: largeManifest,
      })
      expect(Buffer.byteLength(largePayload, 'utf8')).toBeGreaterThan(2 * 1024 * 1024)

      // Large (> 4 KiB) body skips edge policy decision and streams untouched to the worker.
      let receivedManifestBody = ''
      const manifestWorkerFetcher = vi.fn(async (input: Request) => {
        receivedManifestBody = await input.text()
        return Response.json({ error: 'serving_region_blocked' }, { status: 403 })
      })
      vi.stubGlobal('fetch', manifestWorkerFetcher)
      parseSpy.mockClear()
      const forwardedLargeManifest = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'JFK', largePayload))
      expect(forwardedLargeManifest.status).toBe(403)
      expect(manifestWorkerFetcher).toHaveBeenCalledTimes(1)
      expect(receivedManifestBody).toBe(largePayload)
      expect(parseSpy.mock.calls.some(([arg]) => arg === largePayload || String(arg).length > 4096)).toBe(false)

      // Allowed CDG request streams the full 2 MB body through to the worker untouched.
      const manifestAllowedFetcher = vi.fn(async (input: Request) => {
        receivedManifestBody = await input.text()
        return Response.json({ totalSize: 123, knownFiles: 10_000, unknownFiles: 0 })
      })
      vi.stubGlobal('fetch', manifestAllowedFetcher)
      parseSpy.mockClear()
      const allowedManifest = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'CDG', largePayload))
      expect(allowedManifest.status).toBe(200)
      expect(manifestAllowedFetcher).toHaveBeenCalledTimes(1)
      expect(receivedManifestBody).toBe(largePayload)
      expect(parseSpy.mock.calls.some(([arg]) => arg === largePayload || String(arg).length > 4096)).toBe(false)

      // 6. Duplicate app_id past 4 KiB:
      // - Prefix has restricted app, tail has unrestricted app: JFK must reach worker and get 200 (never rejected on unverified prefix).
      const duplicateTailUnrestricted = `{"app_id":"com.colo.restricted.eu","platform":"ios","manifest":[${Array.from({ length: 80 }, (_, i) => `{"file_name":"assets/pad-${i}.js","file_hash":"${'a'.repeat(64)}"}`).join(',')}],"app_id":"com.colo.unrestricted.victim"}`
      expect(Buffer.byteLength(duplicateTailUnrestricted, 'utf8')).toBeGreaterThan(4096)
      const tailUnrestrictedFetcher = vi.fn(async () => Response.json({ totalSize: 10, knownFiles: 80, unknownFiles: 0 }))
      vi.stubGlobal('fetch', tailUnrestrictedFetcher)
      const tailRes = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'JFK', duplicateTailUnrestricted))
      expect(tailRes.status).toBe(200)
      expect(tailUnrestrictedFetcher).toHaveBeenCalledTimes(1)

      // - Prefix has unrestricted app, tail has restricted app: worker's policy header must never poison the unrelated app's edge entry.
      const duplicateAppIdPayload = `{"app_id":"com.colo.unrestricted.victim","platform":"ios","manifest":[${Array.from({ length: 80 }, (_, i) => `{"file_name":"assets/pad-${i}.js","file_hash":"${'a'.repeat(64)}"}`).join(',')}],"app_id":"com.colo.restricted.eu"}`
      expect(Buffer.byteLength(duplicateAppIdPayload, 'utf8')).toBeGreaterThan(4096)

      const duplicateFetcher = vi.fn(async () => new Response(JSON.stringify({ totalSize: 10, knownFiles: 1, unknownFiles: 0 }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Serving-Regions': 'EU',
          'X-Serving-Policy-Generation': '1',
        },
      }))
      vi.stubGlobal('fetch', duplicateFetcher)
      const duplicateRes = await builtEpochSnippet.fetch(makeManifestReq('/updates/manifest_size', 'CDG', duplicateAppIdPayload))
      expect(duplicateRes.status).toBe(200)
      expect(duplicateFetcher).toHaveBeenCalledTimes(1)

      // Normal /updates for the unrelated app from JFK must still reach the worker (not 403).
      const victimFetcher = vi.fn(async () => Response.json({ status: 'ok' }))
      vi.stubGlobal('fetch', victimFetcher)
      const victimRes = await builtEpochSnippet.fetch(makeSnippetRequest({ colo: 'JFK' }, 'com.colo.unrestricted.victim'))
      expect(victimRes.status).toBe(200)
      expect(victimFetcher).toHaveBeenCalledTimes(1)

      parseSpy.mockRestore()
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
