import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import files from '../cloudflare_workers/files/index.ts'
import { FILE_READ_TRACKING_QUERY_PARAMS } from '../supabase/functions/_backend/files/file_read_cache.ts'
import { issueServingGrant, SERVING_GRANT_LIFETIME_SECONDS, SERVING_GRANT_QUERY_PARAM } from '../supabase/functions/_backend/plugin_runtime/utils/servingGrant.ts'
import { SERVING_REGIONS } from '../supabase/functions/_backend/plugin_runtime/utils/servingRegions.ts'

const rollout = vi.hoisted(() => ({ epoch: 'test-delivery-epoch' as string | null }))
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ get servingRegionReaderEpoch() { return rollout.epoch } }))
vi.mock('cloudflare:workers', () => ({ WorkerEntrypoint: class {}, DurableObject: class {} }))
// The inner handler represents an already warm managed cache. The actual
// default entrypoint must deny it before invoking this data-serving layer.
vi.mock('../supabase/functions/_backend/files/files.ts', () => ({ app: new Hono().get('*', c => c.text('uncached bundle')) }))
vi.mock('../supabase/functions/_backend/files/preview.ts', () => ({
  isPreviewSubdomain: (hostname: string) => hostname.endsWith('.preview.capgo.app'),
  handlePreviewSubdomain: vi.fn(),
  withPreviewHostHeaders: (_request: Request, response: Response) => response,
}))

const appId = 'com.example.delivery'
const path = `orgs/example-org/apps/${appId}/bundle.zip`
const secret = 'local-serving-grant-test-secret-32-characters'
const colos = { EU: 'CDG', NA: 'EWR', SA: 'GRU', OC: 'SYD', AS_INDIA: 'BOM', AS_JAPAN: 'NRT', HK: 'HKG', AF: 'JNB', ME: 'DXB' }

function request(host: string, options: { prefix?: string, colo?: string, key?: string, method?: string, grant?: string | null } = {}) {
  const url = new URL(`https://${host}${options.prefix ?? '/files/read/attachments/'}${options.key ?? path}?app_id=com.example.other`)
  if (options.grant)
    url.searchParams.set(SERVING_GRANT_QUERY_PARAM, options.grant)
  const req = new Request(url, { method: options.method ?? 'GET' })
  Object.defineProperty(req, 'cf', { value: { colo: options.colo ?? 'CDG' } })
  return req
}

/** What /updates signs into the URLs it issues for an admitted policy. */
async function grantFor(regions: string[], mode: 'route' | 'block' = 'route', grantAppId = appId, key = secret, now = Date.now()) {
  const c = { env: { SERVING_REGION_SIGNING_KEY: key } } as never
  const grant = await issueServingGrant(c, grantAppId, { regions: regions as never, mode }, now)
  if (!grant)
    throw new Error('expected a grant')
  return grant
}

function fixture() {
  let regions: string[] = [...SERVING_REGIONS]
  const get = vi.fn(async () => ({ json: async () => ({ f: 1, app_id: appId, generation: '1', policy: { regions, mode: 'route' } }) }))
  const fetch = vi.fn(async () => new Response('warm bundle', { headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } }))
  const env = { PLUGIN_STATE_POINTERS: { get }, SERVING_REGION_SIGNING_KEY: secret }
  const ctx = { props: {}, exports: { CachedFiles: { fetch } }, waitUntil: vi.fn(), passThroughOnException: vi.fn() }
  return { get, fetch, env, ctx, deselectEurope: () => { regions = regions.filter(region => region !== 'EU') } }
}

beforeEach(() => { rollout.epoch = 'test-delivery-epoch' })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('granted bundle delivery', () => {
  it('serves a 5k-file delta with zero policy reads', async () => {
    const f = fixture()
    const grant = await grantFor(['NA'], 'block')
    for (let index = 0; index < 5000; index++) {
      const response = await files.fetch(request('plugin.eu.capgo.app', { colo: 'EWR', key: `orgs/example-org/apps/${appId}/delta/${index}.js`, grant }), f.env, f.ctx)
      expect(response.status).toBe(200)
    }
    expect(f.get).not.toHaveBeenCalled()
    expect(f.fetch).toHaveBeenCalledTimes(5000)
  })

  it.each(SERVING_REGIONS)('allows the signed %s region and denies a deselected one from local crypto only', async (region) => {
    const f = fixture()
    const grant = await grantFor([region], 'block')
    const allowed = await files.fetch(request('updates.example.com', { colo: colos[region], grant }), f.env, f.ctx)
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('cache-control')).toContain('no-store')
    const other = SERVING_REGIONS.find(item => item !== region)!
    expect((await files.fetch(request('updates.example.com', { colo: colos[other], grant }), f.env, f.ctx)).status).toBe(403)
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(f.get).not.toHaveBeenCalled()
  })

  it.each(['/files/read/attachments/', '/private/files/read/attachments/'])('applies the grant on the %s alias, HEAD and range downloads', async (prefix) => {
    const f = fixture()
    const grant = await grantFor(['NA'])
    for (const method of ['GET', 'HEAD']) {
      const req = request('updates.example.com', { prefix, colo: 'CDG', method, grant })
      req.headers.set('range', 'bytes=0-15')
      expect((await files.fetch(req, f.env, f.ctx)).status).toBe(403)
    }
    expect(f.fetch).not.toHaveBeenCalled()
    expect(f.get).not.toHaveBeenCalled()
  })

  it('denies an unattested ingress of a restricted grant', async () => {
    const f = fixture()
    const grant = await grantFor([...SERVING_REGIONS], 'block')
    expect((await files.fetch(request('files.capgo.app', { colo: 'UNKNOWN', grant }), f.env, f.ctx)).status).toBe(403)
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('serves an unrestricted grant from any ingress, including an unknown one', async () => {
    const f = fixture()
    const grant = await grantFor([...SERVING_REGIONS])
    expect((await files.fetch(request('files.capgo.app', { colo: 'UNKNOWN', grant }), f.env, f.ctx)).status).toBe(200)
    expect(f.get).not.toHaveBeenCalled()
  })

  it.each([
    ['another app', async () => grantFor(['EU'], 'route', 'com.example.other')],
    ['another key', async () => grantFor(['EU'], 'route', appId, 'another-serving-grant-secret-32-characters')],
    ['a tampered region set', async () => (await grantFor(['NA'], 'block')).replace(/^\d+/, String(2 ** 9 + 1))],
    ['an expired grant', async () => grantFor(['EU'], 'route', appId, secret, Date.now() - (SERVING_GRANT_LIFETIME_SECONDS + 7200) * 1000)],
    ['a grant beyond its lifetime', async () => grantFor(['EU'], 'route', appId, secret, Date.now() + 2 * 24 * 3600 * 1000)],
    ['garbage', async () => 'not-a-grant'],
  ])('falls back to the current policy for %s', async (_, makeGrant) => {
    const f = fixture()
    f.deselectEurope()
    expect((await files.fetch(request('files.capgo.app', { colo: 'CDG', grant: await makeGrant() }), f.env, f.ctx)).status).toBe(403)
    expect(f.get).toHaveBeenCalledOnce()
    expect(f.fetch).not.toHaveBeenCalled()
  })

  it('stops accepting a verified grant after the signing key rotates', async () => {
    const f = fixture()
    f.deselectEurope()
    const grant = await grantFor(['EU'])
    expect((await files.fetch(request('files.capgo.app', { colo: 'CDG', grant }), f.env, f.ctx)).status).toBe(200)
    const rotated = { ...f.env, SERVING_REGION_SIGNING_KEY: 'rotated-serving-grant-secret-32-characters' }
    expect((await files.fetch(request('files.capgo.app', { colo: 'CDG', grant }), rotated, f.ctx)).status).toBe(403)
    expect(f.get).toHaveBeenCalledOnce()
  })

  it('never splits the byte caches by grant', () => {
    expect(FILE_READ_TRACKING_QUERY_PARAMS).toContain(SERVING_GRANT_QUERY_PARAM)
  })

  it('repeats one grant value for every URL issued within the same hour', async () => {
    const now = Date.UTC(2026, 10, 28, 12, 0, 5)
    expect(await grantFor(['NA'], 'block', appId, secret, now)).toBe(await grantFor(['NA'], 'block', appId, secret, now + 3000_000))
  })
})

describe('ungranted bundle delivery', () => {
  it.each(['files.capgo.app', 'api.capgo.app', 'plugin.eu.capgo.app', 'updates.example.com'])('checks the current policy for an ungranted URL on %s', async (host) => {
    const f = fixture()
    expect((await files.fetch(request(host), f.env, f.ctx)).status).toBe(200)
    f.deselectEurope()
    const denied = await files.fetch(request(host), f.env, f.ctx)
    expect(denied.status).toBe(403)
    expect(await denied.text()).not.toContain('bundle')
    expect(f.fetch).toHaveBeenCalledTimes(1)
  })
  it('does not serve an ungranted warm URL when policy is unavailable', async () => {
    const f = fixture()
    f.get.mockRejectedValue(new Error('Synthetic unavailable policy'))
    expect((await files.fetch(request('files.capgo.app'), f.env, f.ctx)).status).toBe(503)
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it('does not allow an unscoped old key to guess an app from a query parameter, even with a grant', async () => {
    const f = fixture()
    const grant = await grantFor([...SERVING_REGIONS])
    expect((await files.fetch(request('files.capgo.app', { key: 'legacy.zip', grant }), f.env, f.ctx)).status).toBe(503)
    expect(f.fetch).not.toHaveBeenCalled()
  })
  it('ignores grants and checks the policy when no signing key is configured', async () => {
    const f = fixture()
    f.deselectEurope()
    const grant = await grantFor([...SERVING_REGIONS])
    const { SERVING_REGION_SIGNING_KEY: _key, ...env } = f.env
    expect((await files.fetch(request('files.capgo.app', { colo: 'CDG', grant }), env, f.ctx)).status).toBe(403)
    expect(f.get).toHaveBeenCalledOnce()
  })
  it('retains legacy cache behavior with zero policy reads in the disabled build', async () => {
    rollout.epoch = null
    const f = fixture()
    const response = await files.fetch(request('files.capgo.app'), f.env, f.ctx)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('immutable')
    expect(f.get).not.toHaveBeenCalled()
  })

  it('denies old public preview URLs before their managed byte cache', async () => {
    const f = fixture()
    f.deselectEurope()
    const req = request('123-com-0example-0delivery.preview.capgo.app', { prefix: '/', key: 'index.html' })
    expect((await files.fetch(req, f.env, f.ctx)).status).toBe(403)
    expect(f.fetch).not.toHaveBeenCalled()
    // Even an allowed device cannot reach preview's unrestricted DB lane.
    const allowedRegion = request('123-com-0example-0delivery.preview.capgo.app', { prefix: '/', colo: 'EWR', key: 'index.html' })
    expect((await files.fetch(allowedRegion, f.env, f.ctx)).status).toBe(503)
    expect(f.fetch).not.toHaveBeenCalled()
  })
})
