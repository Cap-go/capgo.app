import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getBundleUrl, getManifestUrl, servingDownloadGrant } from '../supabase/functions/_backend/plugin_runtime/utils/downloadUrl.ts'
import { SERVING_GRANT_QUERY_PARAM, verifyServingGrant } from '../supabase/functions/_backend/plugin_runtime/utils/servingGrant.ts'
import { admitServingRequest } from '../supabase/functions/_backend/plugin_runtime/utils/servingPolicyAdmission.ts'

const state = vi.hoisted(() => ({ epoch: 'test-download-epoch' as string | null, runtime: 'workerd' }))
const signedUrl = vi.hoisted(() => vi.fn(async () => 'https://storage.example.com/direct-signed-url'))
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ get servingRegionReaderEpoch() { return state.epoch } }))
vi.mock('hono/adapter', () => ({ getRuntimeKey: () => state.runtime }))
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/s3.ts', () => ({ s3: { getSignedUrl: signedUrl } }))
const key = 'orgs/example/apps/com.example.delivery/bundle.zip'
const app = new Hono()
app.get('/', async c => c.json({
  url: await getBundleUrl(c, key, 'fake-device', 'checksum'),
  manifest: getManifestUrl(c, 123, [{ s3_path: key, file_name: 'index.html', file_hash: 'fake-hash' }], 'fake-device'),
}))
afterEach(() => { state.epoch = 'test-download-epoch'; state.runtime = 'workerd'; signedUrl.mockClear() })
describe('enforcing download URLs', () => {
  it.each(['workerd', 'deno'])('keeps %s zip and manifest URLs behind the current-policy file ingress', async (runtime) => {
    state.runtime = runtime
    const result = await (await app.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/' })).json()
    expect(result).toMatchObject({
      url: `https://files.example.com/files/read/attachments/${key}?key=checksum&device_id=fake-device`,
      manifest: [{ download_url: `https://files.example.com/files/read/attachments/${key}?key=123&device_id=fake-device` }],
    })
    expect(signedUrl).not.toHaveBeenCalled()
  })
  it('keeps legacy Deno URLs unchanged while enforcement is disabled', async () => {
    state.epoch = null
    state.runtime = 'deno'
    const result = await (await app.request('https://updates.example.com/', undefined, { PLUGIN_FILE_DOWNLOAD_BASE_URL: 'https://files.example.com/files/read/attachments/' })).json()
    expect(result).toMatchObject({ url: 'https://storage.example.com/direct-signed-url' })
    expect(signedUrl).toHaveBeenCalledOnce()
  })
  it('fails unavailable instead of using an arbitrary custom API host when file ingress is missing', async () => {
    expect((await app.request('https://updates.example.com/')).status).toBe(503)
    expect(signedUrl).not.toHaveBeenCalled()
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
})
