import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getBundleUrl, getManifestUrl, servingDownloadGrant } from '../backend/functions/_backend/plugin_runtime/utils/downloadUrl.ts'
import { SERVING_GRANT_QUERY_PARAM, verifyServingGrant } from '../backend/functions/_backend/plugin_runtime/utils/servingGrant.ts'
import { admitServingRequest } from '../backend/functions/_backend/plugin_runtime/utils/servingPolicyAdmission.ts'

const state = vi.hoisted(() => ({ epoch: 'test-download-epoch' as string | null }))
vi.mock('../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ get servingRegionReaderEpoch() { return state.epoch } }))
const key = 'orgs/example/apps/com.example.delivery/bundle.zip'
const app = new Hono()
app.get('/', async c => c.json({
  url: await getBundleUrl(c, key, 'fake-device', 'checksum'),
  manifest: getManifestUrl(c, 123, [{ s3_path: key, file_name: 'index.html', file_hash: 'fake-hash' }], 'fake-device'),
}))
beforeEach(() => { vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '') })
afterEach(() => { vi.unstubAllEnvs(); state.epoch = 'test-download-epoch' })
describe('enforcing download URLs', () => {
  it('preserves checksummed names while decoding legacy names for the same URL', async () => {
    state.epoch = null
    const entries = [{ s3_path: 'delta/hash_a%20b.js', file_name: 'a%20b.js', file_hash: 'abc' }]
    const route = new Hono().get('/', c => c.json({
      current: getManifestUrl(c, 123, entries, 'device', null, true),
      legacy: getManifestUrl(c, 123, entries, 'device'),
    }))
    const result = await (await route.request('https://updates.example.com/')).json()
    expect(result).toMatchObject({
      current: [{ file_name: 'a%20b.js' }],
      legacy: [{ file_name: 'a b.js' }],
    })
  })

  it('keeps zip and manifest URLs behind the current-policy file ingress', async () => {
    const result = await (await app.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/' })).json()
    expect(result).toMatchObject({
      url: `https://files.example.com/files/read/attachments/${key}?key=checksum&device_id=fake-device`,
      manifest: [{ download_url: `https://files.example.com/files/read/attachments/${key}?key=123&device_id=fake-device` }],
    })
  })
  it('fails unavailable instead of using an arbitrary custom API host when file ingress is missing', async () => {
    expect((await app.request('https://updates.example.com/')).status).toBe(503)
  })
  it('fails a delta-only manifest unavailable instead of answering an empty file list', async () => {
    const manifestOnly = new Hono().get('/', c => c.json(getManifestUrl(c, 123, [{ s3_path: key, file_name: 'index.html', file_hash: 'fake-hash' }], 'fake-device')))
    const response = await manifestOnly.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'not a url' })
    expect(response.status).toBe(503)
  })
  it('rejects enforcing file ingress URLs containing bare trailing ? or # delimiters', async () => {
    for (const invalidBase of [
      'https://files.example.com/files/read/attachments/?',
      'https://files.example.com/files/read/attachments/#',
    ]) {
      expect((await app.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: invalidBase })).status).toBe(503)
    }
  })
  it('signs the admitted policy once into every zip and manifest URL', async () => {
    const secret = 'local-download-grant-test-secret-32-characters'
    const signed = new Hono()
    signed.get('/', async (c) => {
      admitServingRequest(c, { appId: 'com.example.delivery', policy: { regions: ['NA', 'HK'], mode: 'route' } })
      const grant = await servingDownloadGrant(c)
      return c.json({
        grant,
        verified: await verifyServingGrant(c, 'com.example.delivery', grant),
        url: await getBundleUrl(c, key, 'fake-device', 'checksum'),
        manifest: getManifestUrl(c, 123, [{ s3_path: key, file_name: 'a.js', file_hash: 'a' }, { s3_path: key, file_name: 'b.js', file_hash: 'b' }], 'fake-device', grant),
      })
    })
    const result = await (await signed.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/', SERVING_REGION_SIGNING_KEY: secret })).json() as { grant: string, verified: unknown, url: string, manifest: { download_url: string }[] }
    expect(result.grant).toMatch(/^\d+\.\d+\.[\w-]{22}$/)
    expect(result.verified).toEqual({ regions: ['NA', 'HK'], mode: 'block' })
    for (const url of [result.url, ...result.manifest.map(entry => entry.download_url)])
      expect(new URL(url).searchParams.get(SERVING_GRANT_QUERY_PARAM)).toBe(result.grant)
  })
  it('issues ungranted URLs (checked at the files ingress) without a signing key', async () => {
    const unsigned = new Hono()
    unsigned.get('/', async (c) => {
      admitServingRequest(c, { appId: 'com.example.delivery', policy: { regions: ['NA'], mode: 'route' } })
      return c.json({ url: await getBundleUrl(c, key, 'fake-device', 'checksum') })
    })
    const result = await (await unsigned.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/' })).json() as { url: string }
    expect(result.url).toBe(`https://files.example.com/files/read/attachments/${key}?key=checksum&device_id=fake-device`)
  })
  it('omits device_id from enforcing zip and manifest URLs when FILES_BANDWIDTH_ZONE_TAGS is set', async () => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '0123456789abcdef0123456789abcdef')
    const secret = 'local-download-grant-test-secret-32-characters'
    const hosted = new Hono()
    hosted.get('/', async (c) => {
      const deviceId = c.req.query('device') ?? 'device-a'
      admitServingRequest(c, { appId: 'com.example.delivery', policy: { regions: ['NA'], mode: 'route' } })
      const grant = await servingDownloadGrant(c)
      return c.json({
        url: await getBundleUrl(c, key, deviceId, 'checksum'),
        manifest: getManifestUrl(c, 123, [{ s3_path: key, file_name: 'a.js', file_hash: 'a' }], deviceId, grant),
      })
    })
    const bindings = {
      PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/',
      SERVING_REGION_SIGNING_KEY: secret,
    }
    const first = await (await hosted.request('https://updates.example.com/?device=device-a', undefined, bindings)).json() as { url: string, manifest: { download_url: string }[] }
    const second = await (await hosted.request('https://updates.example.com/?device=device-b', undefined, bindings)).json() as { url: string, manifest: { download_url: string }[] }

    const firstBundleUrl = new URL(first.url)
    const firstManifestUrl = new URL(first.manifest[0].download_url)
    expect(firstBundleUrl.searchParams.has('device_id')).toBe(false)
    expect(firstBundleUrl.searchParams.get('key')).toBe('checksum')
    expect(firstBundleUrl.searchParams.get(SERVING_GRANT_QUERY_PARAM)).toBeTruthy()
    expect(firstManifestUrl.searchParams.has('device_id')).toBe(false)
    expect(firstManifestUrl.searchParams.get('key')).toBe('123')
    expect(firstManifestUrl.searchParams.get(SERVING_GRANT_QUERY_PARAM)).toBeTruthy()
    // Without per-device query params, distinct devices get byte-identical download URLs.
    expect(first).toEqual(second)
  })
  it('omits device_id on standard workerd download URLs when FILES_BANDWIDTH_ZONE_TAGS is set, and keeps it when unset', async () => {
    state.epoch = null
    const standard = new Hono()
    standard.get('/', async (c) => {
      const deviceId = c.req.query('device') ?? 'device-a'
      return c.json({
        url: await getBundleUrl(c, key, deviceId, 'checksum'),
        manifest: getManifestUrl(c, 123, [{ s3_path: key, file_name: 'index.html', file_hash: 'fake-hash' }], deviceId),
      })
    })
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '0123456789abcdef0123456789abcdef')
    const withZone = await (await standard.request('https://updates.example.com/?device=device-a')).json() as { url: string, manifest: { download_url: string }[] }
    const withZoneOtherDevice = await (await standard.request('https://updates.example.com/?device=device-b')).json() as { url: string, manifest: { download_url: string }[] }
    expect(withZone).toEqual({
      url: `https://updates.example.com/files/read/attachments/${key}?key=checksum`,
      manifest: [{ file_name: 'index.html', file_hash: 'fake-hash', download_url: `https://updates.example.com/files/read/attachments/${key}?key=123` }],
    })
    expect(withZone).toEqual(withZoneOtherDevice)

    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '')
    const selfHosted = await (await standard.request('https://updates.example.com/?device=device-a')).json() as { url: string, manifest: { download_url: string }[] }
    expect(selfHosted).toEqual({
      url: `https://updates.example.com/files/read/attachments/${key}?key=checksum&device_id=device-a`,
      manifest: [{ file_name: 'index.html', file_hash: 'fake-hash', download_url: `https://updates.example.com/files/read/attachments/${key}?key=123&device_id=device-a` }],
    })
  })

  it('produces byte-identical gated and ungated manifest URLs across edge-case s3_path strings and special query params', async () => {
    const baseHref = 'https://files.example.com/files/read/attachments/'
    const edgePaths = [
      'orgs/org-1/apps/com.app/delta/0123456789abcdef_assets/index.html',
      'orgs/org-1/apps/com.app/delta/hash_assets/with spaces/file name.js',
      'orgs/org-1/apps/com.app/delta/hash_assets/café/猫.png',
      'orgs/org-1/apps/com.app/delta/hash_assets/sad_post_grey%402x.png',
      'orgs/org-1/apps/com.app/delta/hash_%2Ehtaccess',
      'orgs/org-1/apps/com.app/delta/hash_100%25.txt',
      'orgs/org-1/apps/com.app/delta/hash_query?a=1&b=2#frag',
      'orgs/org-1/apps/com.app/delta/hash_plus+at@colon:semi;.js',
      "orgs/org-1/apps/com.app/delta/hash_!~*'().js",
      'orgs/org-1/apps/com.app/delta/hash_a/./b',
      'orgs/org-1/apps/com.app/delta/hash_a/../b',
      '.',
      '..',
      './leading-dot-seg',
      '../leading-dotdot-seg',
      'a/b/.',
      'a/b/..',
      'a/.hidden',
      'a/..hidden',
      'a/...',
      'a/foo..bar',
      'a/trailing-dot.',
      '/leading/slash.js',
      '//double/leading.js',
      'a//b///c.js',
      'a/b/',
    ]
    const referenceGatedUrl = (s3Path: string, versionId: number, deviceId: string | null, grant: string | null) => {
      const url = new URL(baseHref)
      url.pathname += s3Path.split('/').map(encodeURIComponent).join('/')
      url.searchParams.set('key', String(versionId))
      if (deviceId !== null)
        url.searchParams.set('device_id', deviceId)
      if (grant)
        url.searchParams.set(SERVING_GRANT_QUERY_PARAM, grant)
      return url.href
    }

    const manifestInput = [
      ...edgePaths.map((s3_path, i) => ({ s3_path, file_name: `file-${i}.js`, file_hash: `hash-${i}` })),
      { s3_path: null, file_name: 'missing.js', file_hash: 'none' },
      { s3_path: '', file_name: 'empty.js', file_hash: 'none' },
    ]

    for (const { deviceId, grant, zoneTags } of [
      { deviceId: 'dev-1', grant: null, zoneTags: '' },
      { deviceId: 'dev 1&2=3+é', grant: '1790957600.1.abcdefghijklmnopqrstuv', zoneTags: '' },
      { deviceId: 'dev-ignored', grant: '1790957600.1.abcdefghijklmnopqrstuv', zoneTags: '0123456789abcdef0123456789abcdef' },
    ]) {
      vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', zoneTags)
      state.epoch = 'test-download-epoch'
      const gatedApp = new Hono().get('/', c => c.json(getManifestUrl(c, 456, manifestInput, deviceId, grant)))
      const gatedResult = await (await gatedApp.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: baseHref })).json() as Array<{ download_url: string }>
      expect(gatedResult).toHaveLength(edgePaths.length)
      for (let i = 0; i < edgePaths.length; i++) {
        expect(gatedResult[i]!.download_url).toBe(
          referenceGatedUrl(edgePaths[i]!, 456, zoneTags ? null : deviceId, grant),
        )
      }

      state.epoch = null
      const ungatedApp = new Hono().get('/', c => c.json(getManifestUrl(c, 456, manifestInput, deviceId, grant)))
      const ungatedResult = await (await ungatedApp.request('https://updates.example.com/')).json() as Array<{ download_url: string }>
      expect(ungatedResult).toHaveLength(edgePaths.length)
      const expectedSuffix = zoneTags ? '?key=456' : `?key=456&device_id=${deviceId}`
      for (let i = 0; i < edgePaths.length; i++) {
        expect(ungatedResult[i]!.download_url).toBe(`https://updates.example.com/files/read/attachments/${edgePaths[i]!}${expectedSuffix}`)
      }
    }
  })

  it('handles 5,000-entry gated and ungated manifests preserving order and skipping missing paths', async () => {
    const baseHref = 'https://files.example.com/files/read/attachments/'
    const grant = '1790957600.1.abcdefghijklmnopqrstuv'
    const manifestInput = Array.from({ length: 5_000 }, (_, i) => ({
      s3_path: i === 2_500 ? null : `orgs/org-1/apps/com.app/delta/${i.toString(16).padStart(64, '0')}_assets/file-${i}${i % 500 === 0 ? ' copy' : ''}.js`,
      file_name: `assets/file-${i}.js`,
      file_hash: i.toString(16).padStart(64, '0'),
    }))

    state.epoch = 'test-download-epoch'
    const gatedApp = new Hono().get('/', c => c.json(getManifestUrl(c, 789, manifestInput, 'device-5k', grant)))
    const gatedResult = await (await gatedApp.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: baseHref })).json() as Array<{ file_name: string, download_url: string }>
    expect(gatedResult).toHaveLength(4_999)
    expect(gatedResult[0]!.download_url).toBe(`${baseHref}${manifestInput[0]!.s3_path!.replaceAll(' ', '%20')}?key=789&device_id=device-5k&sg=${grant}`)
    expect(gatedResult[1]!.download_url).toBe(`${baseHref}${manifestInput[1]!.s3_path!}?key=789&device_id=device-5k&sg=${grant}`)
    expect(gatedResult[4_998]!.file_name).toBe('assets/file-4999.js')

    state.epoch = null
    const ungatedApp = new Hono().get('/', c => c.json(getManifestUrl(c, 789, manifestInput, 'device-5k', grant)))
    const ungatedResult = await (await ungatedApp.request('https://updates.example.com/')).json() as Array<{ file_name: string, download_url: string }>
    expect(ungatedResult).toHaveLength(4_999)
    expect(ungatedResult[1]!.download_url).toBe(`https://updates.example.com/files/read/attachments/${manifestInput[1]!.s3_path!}?key=789&device_id=device-5k`)
  })
})
