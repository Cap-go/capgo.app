import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createDirectApiKeyWithBindings,
  executeSQL,
  fetchTestRequest,
  getEndpointUrl,
  ORG_ID,
  resetAndSeedAppData,
  resetAppData,
  USER_ID,
} from './test-utils.ts'

const id = randomUUID()
const APP_ID = `com.demo.preview-version-ownership.${id}`

type KeyName = 'preview' | 'otherPreview' | 'admin'
interface TestKey { id: number, key: string, rbacId: string }
interface TestVersion { id: number, name: string }

const keys = {} as Record<KeyName, TestKey>

async function createKey(name: KeyName, appRoleName: string) {
  const created = await createDirectApiKeyWithBindings({
    key: randomUUID(),
    name: `preview-version-ownership-${name}-${id}`,
    orgId: ORG_ID,
    roleName: 'apikey_org_reader',
    appId: APP_ID,
    appRoleName,
  })
  keys[name] = { id: created.id, key: created.key!, rbacId: created.rbac_id }
}

/** Inserts a version with the key in the request headers, so the real trigger records its creator. */
async function createVersion(creator: KeyName, storageProvider = 'r2-direct'): Promise<TestVersion> {
  const name = `1.0.0-${randomUUID()}`
  const [row] = await executeSQL<{ id: string, created_by: string | null }>(
    `WITH request AS MATERIALIZED (SELECT pg_catalog.set_config('request.headers', $1, true))
     INSERT INTO public.app_versions (app_id, name, checksum, owner_org, user_id, storage_provider)
     SELECT $2, $3, '', $4::uuid, $5::uuid, $6 FROM request
     RETURNING id, created_by_apikey_rbac_id::text AS created_by`,
    [JSON.stringify({ capgkey: keys[creator].key }), APP_ID, name, ORG_ID, USER_ID, storageProvider],
  )
  expect(row!.created_by).toBe(creator === 'admin' ? null : keys[creator].rbacId)
  return { id: Number(row!.id), name }
}

async function send(path: string, method: string, caller: KeyName, body: unknown) {
  const response = await fetchTestRequest(getEndpointUrl(path), {
    method,
    headers: { 'Content-Type': 'application/json', 'Authorization': keys[caller].key },
    body: JSON.stringify(body),
  })
  return { status: response.status, data: await response.json() as Record<string, any> }
}

const routes = {
  set_manifest: (caller: KeyName, version: TestVersion) => send('/private/set_manifest', 'POST', caller, {
    app_id: APP_ID,
    name: version.name,
    manifest: [{ file_name: 'index.html', s3_path: `orgs/${ORG_ID}/apps/${APP_ID}/delta/${version.id}_index.html`, file_hash: `hash-${version.id}` }],
  }),
  request_manifest_upload: (caller: KeyName, version: TestVersion) => send('/private/request_manifest_upload', 'POST', caller, {
    protocol_version: 1,
    version_id: version.id,
    delta_encryption: { enabled: false },
    manifest_upload_auto_enabled: false,
    file_hash_format: 'sha256_hex',
    entries: [{ id: 0, file_name: 'index.html', compression: 'none', file_hash: 'a'.repeat(64), uploaded_bytes_sha256: 'b'.repeat(64), uploaded_bytes_size: 42 }],
  }),
  upload_link: (caller: KeyName, version: TestVersion) => send('/private/upload_link', 'POST', caller, { app_id: APP_ID, name: version.name }),
  delete_failed_version: (caller: KeyName, version: TestVersion) => send('/private/delete_failed_version', 'DELETE', caller, { app_id: APP_ID, name: version.name }),
}
const routeNames = Object.keys(routes) as Array<keyof typeof routes>

async function versionState(version: TestVersion) {
  const [row] = await executeSQL<{ r2_path: string | null, manifest_count: number, file_lists: number }>(
    `SELECT av.r2_path, av.manifest_count,
            (SELECT count(*)::integer FROM public.version_files vf WHERE vf.app_version_id = av.id) AS file_lists
     FROM public.app_versions av WHERE av.id = $1`,
    [version.id],
  )
  return row ?? null
}

const untouched = { r2_path: null, manifest_count: 0, file_lists: 0 }

beforeAll(async () => {
  await resetAndSeedAppData(APP_ID)
  await createKey('preview', 'app_preview')
  await createKey('otherPreview', 'app_preview')
  await createKey('admin', 'app_admin')
})

afterAll(async () => {
  for (const key of Object.values(keys))
    await executeSQL('DELETE FROM public.apikeys WHERE id = $1', [key.id])
  await resetAppData(APP_ID)
})

describe('preview key version ownership on private upload routes', () => {
  describe.each(routeNames)('%s', (route) => {
    it.each(['admin', 'otherPreview'] as const)('returns 403 to a preview key for a version created by the %s key', async (creator) => {
      const version = await createVersion(creator)
      const { status, data } = await routes[route]('preview', version)

      expect(status, JSON.stringify(data)).toBe(403)
      expect(data.error).toBe('preview_version_not_owned')
      expect(data).not.toHaveProperty('entries')
      expect(data).not.toHaveProperty('url')
      expect(await versionState(version)).toEqual(untouched)
    })

    it('accepts a preview key for its own version', async () => {
      const version = await createVersion('preview')
      const { status, data } = await routes[route]('preview', version)
      expect(status, JSON.stringify(data)).toBe(200)
      await expectRouteEffect(route, version, data)
    })

    it.each(['admin', 'preview'] as const)('accepts an app_admin key for a version created by the %s key', async (creator) => {
      const version = await createVersion(creator)
      const { status, data } = await routes[route]('admin', version)
      expect(status, JSON.stringify(data)).toBe(200)
      await expectRouteEffect(route, version, data)
    })
  })

  it.each(['preview', 'admin'] as const)('keeps the uploading-state guard for a finalized version owned by the %s key', async (caller) => {
    const version = await createVersion(caller, 'r2')

    const manifest = await routes.set_manifest(caller, version)
    expect(manifest.status).toBe(400)
    expect(manifest.data.error).toBe('error_version_already_finalized')

    const upload = await routes.request_manifest_upload(caller, version)
    expect(upload.status).toBe(409)
    expect(upload.data.error).toBe('error_version_not_uploadable')

    const link = await routes.upload_link(caller, version)
    expect(link.status).toBe(404)
    expect(link.data.error).toBe('error_version_not_found')

    const deletion = await routes.delete_failed_version(caller, version)
    expect(deletion.status).toBe(400)
    expect(deletion.data.error).toBe('error_already_deleted')

    expect(await versionState(version)).toEqual(untouched)
  })
})

describe('preview key version ownership on attachment uploads', () => {
  const content = new TextEncoder().encode('bundle content')
  const tusHeaders = { 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream' }
  const bundlePath = (version: TestVersion) => `orgs/${ORG_ID}/apps/${APP_ID}/${version.name}.zip`

  function create(caller: KeyName, path: string) {
    return fetch(getEndpointUrl('/files/upload/attachments'), {
      method: 'POST',
      headers: { ...tusHeaders, 'Authorization': keys[caller].key, 'Upload-Length': String(content.byteLength), 'Upload-Metadata': `filename ${btoa(path)}` },
    })
  }

  function patch(caller: KeyName, location: string) {
    return fetch(location, {
      method: 'PATCH',
      headers: { ...tusHeaders, 'Authorization': keys[caller].key, 'Upload-Offset': '0' },
      body: content,
    })
  }

  async function expectNotOwned(response: Response) {
    const text = await response.text()
    expect(response.status, text).toBe(403)
    expect(JSON.parse(text).error).toBe('preview_version_not_owned')
  }

  async function expectUpload(caller: KeyName, path: string) {
    const created = await create(caller, path)
    expect(created.status, await created.clone().text()).toBe(201)
    const patched = await patch(caller, created.headers.get('Location')!)
    expect(patched.status, await patched.clone().text()).toBe(204)
    expect(patched.headers.get('Upload-Offset')).toBe(String(content.byteLength))
  }

  describe.each([['NULL', false], ['set', true]] as const)('with r2_path %s', (_label, hasR2Path) => {
    async function createBundle(creator: KeyName) {
      const version = await createVersion(creator)
      if (hasR2Path)
        await executeSQL('UPDATE public.app_versions SET r2_path = $1 WHERE id = $2', [bundlePath(version), version.id])
      return bundlePath(version)
    }

    it.each(['admin', 'otherPreview'] as const)('returns 403 to a preview key on POST for a bundle created by the %s key', async (creator) => {
      await expectNotOwned(await create('preview', await createBundle(creator)))
    })

    it.each(['admin', 'otherPreview'] as const)('returns 403 to a preview key on PATCH for a bundle created by the %s key', async (creator) => {
      const created = await create(creator, await createBundle(creator))
      expect(created.status).toBe(201)
      const location = created.headers.get('Location')!
      await expectNotOwned(await patch('preview', location))
      expect((await patch(creator, location)).status).toBe(204)
    })

    it('accepts a preview key for its own bundle', async () => {
      await expectUpload('preview', await createBundle('preview'))
    })

    it.each(['admin', 'preview'] as const)('accepts an app_admin key for a bundle created by the %s key', async (creator) => {
      await expectUpload('admin', await createBundle(creator))
    })
  })

  it.each(['preview', 'admin'] as const)('keeps shared delta uploads available to the %s key', async (caller) => {
    await expectUpload(caller, `orgs/${ORG_ID}/apps/${APP_ID}/delta/${randomUUID()}_index.js`)
  })
})

async function expectRouteEffect(route: keyof typeof routes, version: TestVersion, data: Record<string, any>) {
  const state = await versionState(version)
  switch (route) {
    case 'set_manifest':
      expect(data.inserted).toBe(1)
      expect(state).toEqual({ r2_path: null, manifest_count: 1, file_lists: 1 })
      break
    case 'request_manifest_upload':
      expect(data.entries[0].upload_token).toBeTruthy()
      expect(state).toEqual(untouched)
      break
    case 'upload_link':
      expect(data.url).toBeTruthy()
      expect(state).toEqual({ ...untouched, r2_path: `orgs/${ORG_ID}/apps/${APP_ID}/${version.name}.zip` })
      break
    case 'delete_failed_version':
      expect(state).toBeNull()
      break
  }
}
