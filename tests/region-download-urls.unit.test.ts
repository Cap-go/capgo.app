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

  it('produces byte-for-byte identical gated manifest URLs across special characters, dot segments, grants, and device ids', async () => {
    const baseHref = 'https://files.example.com/files/read/attachments/'
    const referenceUrl = (s3Path: string, versionId: number, includeDeviceId: boolean, deviceId: string, grant: string | null) => {
      const url = new URL(baseHref)
      url.pathname += s3Path.split('/').map(encodeURIComponent).join('/')
      url.searchParams.set('key', String(versionId))
      if (includeDeviceId)
        url.searchParams.set('device_id', deviceId)
      if (grant)
        url.searchParams.set(SERVING_GRANT_QUERY_PARAM, grant)
      return url.href
    }

    const s3Paths = [
      'orgs/org-1/apps/com.example/delta/abc_assets/index.html',
      'orgs/org-1/apps/com.example/delta/abc_assets/file with spaces.js',
      'orgs/org-1/apps/com.example/delta/abc_assets/icon@2x.png',
      'orgs/org-1/apps/com.example/delta/abc_assets/icon%402x.png',
      'orgs/org-1/apps/com.example/delta/abc_assets/a+b?c=1#d&e=2.js',
      'orgs/org-1/apps/com.example/delta/abc_assets/unencoded-_.!~\'()*.js',
      'orgs/org-1/apps/com.example/delta/abc_assets/café-日本語.woff2',
      'orgs/org-1/apps/com.example/delta/abc_assets/.htaccess',
      'orgs/org-1/apps/com.example/delta/./sub/../file.js',
      'orgs/org-1/apps/com.example/delta/..',
      '.',
      '/leading-slash.js',
    ]

    const manifestInput = [
      ...s3Paths.map((s3_path, i) => ({ s3_path, file_name: `file-${i}`, file_hash: `hash-${i}` })),
      { s3_path: null, file_name: 'skipped-null', file_hash: 'skip-1' },
      { s3_path: '', file_name: 'skipped-empty', file_hash: 'skip-2' },
    ]

    for (const { zoneTags, deviceId, grant } of [
      { zoneTags: '', deviceId: 'dev with space&id=1', grant: null },
      { zoneTags: '', deviceId: 'fake-device', grant: '1.1700000000.sig_abc-123' },
      { zoneTags: '0123456789abcdef0123456789abcdef', deviceId: 'fake-device', grant: '1.1700000000.sig_abc-123' },
      { zoneTags: '0123456789abcdef0123456789abcdef', deviceId: 'fake-device', grant: null },
    ]) {
      vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', zoneTags)
      const tester = new Hono().get('/', c => c.json(getManifestUrl(c, 456, manifestInput, deviceId, grant)))
      const res = await tester.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: baseHref })
      expect(res.status).toBe(200)
      const entries = await res.json() as { download_url: string }[]
      expect(entries).toHaveLength(s3Paths.length)
      for (let i = 0; i < s3Paths.length; i++) {
        expect(entries[i].download_url, `path=${s3Paths[i]} zone=${zoneTags} grant=${grant}`)
          .toBe(referenceUrl(s3Paths[i], 456, !zoneTags, deviceId, grant))
      }
    }
  })
})
