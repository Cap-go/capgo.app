import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  API_SECRET,
  APIKEY_TEST_ALL,
  executeSQL,
  fetchTestRequest,
  getEndpointUrl,
  getSupabaseClient,
  MANIFEST_SIZE_RECEIPT_SECRET,
  ORG_ID,
  resetAndSeedAppData,
  resetAppData,
  USER_ID,
} from './test-utils.ts'

// Reproduce receipts issued by older deployments without exposing a v1 production signer.
function legacyManifestSizeReceipt(secret: string, path: string, size: number): string {
  const signature = createHmac('sha256', secret).update(`capgo-manifest-size:v1\n${path}\n${size}`).digest('base64url')
  return `v1.${size}.${signature}`
}

const id = randomUUID()
const APP_ID = `com.demo.set-manifest.${id}`
const BUNDLE_NAME = `1.0.0-set-manifest-${id.slice(0, 8)}`

async function createUploadVersion(storageProvider: 'r2-direct' | 'r2' = 'r2-direct', name = BUNDLE_NAME) {
  const { data, error } = await getSupabaseClient()
    .from('app_versions')
    .insert({
      app_id: APP_ID,
      name,
      checksum: randomUUID().replaceAll('-', ''),
      owner_org: ORG_ID,
      user_id: USER_ID,
      storage_provider: storageProvider,
      deleted: false,
    })
    .select('id, owner_org')
    .single()

  if (error || !data)
    throw new Error(`Failed to create version: ${error?.message}`)

  return data
}

function manifestEntries(ownerOrg: string): Array<{ file_name: string, s3_path: string, file_hash: string, file_size?: number, file_size_receipt?: string }> {
  const prefix = `orgs/${ownerOrg}/apps/${APP_ID}/delta`
  return [
    {
      file_name: 'index.html',
      s3_path: `${prefix}/hash1_index.html`,
      file_hash: 'hash1',
      file_size: 999999, // must be ignored by backend
    },
    {
      file_name: 'main.js',
      s3_path: `${prefix}/hash2_main.js`,
      file_hash: 'hash2',
    },
  ]
}

describe('[POST] /private/set_manifest', () => {
  beforeAll(async () => {
    await resetAndSeedAppData(APP_ID)
  })

  afterAll(async () => {
    await resetAppData(APP_ID)
  })

  it('writes manifest rows with file_size 0 and keeps legacy jsonb path unused', async () => {
    const version = await createUploadVersion('r2-direct')
    const body = {
      app_id: APP_ID,
      name: BUNDLE_NAME,
      manifest_checksum: `mldsa65:${'a'.repeat(64)}:${'A'.repeat(4412)}`,
      manifest: manifestEntries(version.owner_org),
    }

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify(body),
    })

    expect(response.status).toBe(200)
    const json = await response.json() as { status: string, inserted: number, alreadyPresent: boolean }
    expect(json.status).toBe('ok')
    expect(json).toHaveProperty('manifest_checksum', body.manifest_checksum)
    expect(json.inserted).toBe(2)
    expect(json.alreadyPresent).toBe(false)

    const { data: rows, error } = await getSupabaseClient()
      .from('manifest')
      .select('file_name, file_hash, s3_path, file_size')
      .eq('app_version_id', version.id)
      .order('file_name')

    expect(error).toBeNull()
    expect(rows).toHaveLength(2)
    expect(rows?.every(row => row.file_size === 0)).toBe(true)
    expect(rows?.map(row => row.file_name)).toEqual(['index.html', 'main.js'])

    const deltaRows = await executeSQL<{ file_name: string, file_size: string, queued: number }>(
      `SELECT df.file_name, df.file_size,
              (SELECT count(*)::integer FROM pgmq.q_on_manifest_create q
               WHERE q.message->'payload'->>'table' = 'delta_files'
                 AND q.message->'payload'->'record'->>'id' = df.id::text) AS queued
       FROM public.version_files vf
       CROSS JOIN LATERAL unnest(vf.file_ids) WITH ORDINALITY AS entry(file_id, ord)
       INNER JOIN public.delta_files df ON df.id = entry.file_id
       WHERE vf.app_version_id = $1
       ORDER BY entry.ord`,
      [version.id],
    )
    expect(deltaRows.map(row => [row.file_name, Number(row.file_size), row.queued])).toEqual([
      ['index.html', 0, 1],
      ['main.js', 0, 1],
    ])

    const { data: appVersion } = await getSupabaseClient()
      .from('app_versions')
      .select('manifest, manifest_count, manifest_checksum')
      .eq('id', version.id)
      .single()

    expect(appVersion?.manifest).toBeNull()
    expect(appVersion?.manifest_count).toBe(2)
    expect(appVersion?.manifest_checksum).toBe(body.manifest_checksum)

    // Idempotent retry
    const retry = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify(body),
    })
    expect(retry.status).toBe(200)
    const retryJson = await retry.json() as { inserted: number, alreadyPresent: boolean }
    expect(retryJson).toHaveProperty('manifest_checksum', body.manifest_checksum)
    expect(retryJson.alreadyPresent).toBe(true)
    expect(retryJson.inserted).toBe(0)

    const changed = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ ...body, manifest_checksum: body.manifest_checksum.replace('aaaa', 'bbbb') }),
    })
    expect(changed.status).toBe(200)
    expect(await changed.json()).not.toHaveProperty('manifest_checksum')
  })

  it('stores receipt-verified sizes without queueing R2 lookups', async () => {
    const name = `${BUNDLE_NAME}-receipts`
    const version = await createUploadVersion('r2-direct', name)
    const entries = manifestEntries(version.owner_org)
    const sizes = [321, 654]
    const manifest = await Promise.all(entries.map(async (entry, index) => ({
      ...entry,
      file_size_receipt: await legacyManifestSizeReceipt(MANIFEST_SIZE_RECEIPT_SECRET, entry.s3_path, sizes[index]!),
    })))

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ app_id: APP_ID, name, manifest }),
    })

    expect(response.status, await response.clone().text()).toBe(200)
    const rows = await executeSQL<{ file_size: number }>(
      'SELECT file_size FROM public.manifest WHERE app_version_id = $1 ORDER BY file_name',
      [version.id],
    )
    expect(rows.map(row => Number(row.file_size))).toEqual(sizes)
    const [queued] = await executeSQL<{ count: number }>(
      `SELECT count(*)::integer AS count FROM pgmq.q_on_manifest_create
       WHERE message->'payload'->'record'->>'app_version_id' = $1`,
      [String(version.id)],
    )
    expect(queued?.count).toBe(0)

    const deltaSizes = await executeSQL<{ file_size: string }>(
      `SELECT df.file_size
       FROM public.version_files vf
       CROSS JOIN LATERAL unnest(vf.file_ids) WITH ORDINALITY AS entry(file_id, ord)
       INNER JOIN public.delta_files df ON df.id = entry.file_id
       WHERE vf.app_version_id = $1
       ORDER BY entry.ord`,
      [version.id],
    )
    expect(deltaSizes.map(row => Number(row.file_size))).toEqual(sizes)
  })

  it('does not mark legacy manifest rows as receipt-backed on retry', async () => {
    const name = `${BUNDLE_NAME}-legacy-receipt-retry`
    const version = await createUploadVersion('r2-direct', name)
    const entries = manifestEntries(version.owner_org)

    const legacyResponse = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ app_id: APP_ID, name, manifest: entries }),
    })
    expect(legacyResponse.status).toBe(200)
    const sizesBefore = await executeSQL<{ file_size: string }>('SELECT file_size FROM public.manifest WHERE app_version_id = $1 ORDER BY file_name', [version.id])

    const manifest = await Promise.all(entries.map(async entry => ({
      ...entry,
      file_size_receipt: await legacyManifestSizeReceipt(MANIFEST_SIZE_RECEIPT_SECRET, entry.s3_path, 321),
    })))
    const receiptRetry = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ app_id: APP_ID, name, manifest }),
    })
    expect(receiptRetry.status).toBe(200)

    // The retry is a no-op: receipts are not applied to an already stored version.
    const sizesAfter = await executeSQL<{ file_size: string }>('SELECT file_size FROM public.manifest WHERE app_version_id = $1 ORDER BY file_name', [version.id])
    expect(sizesAfter).toEqual(sizesBefore)
    const [versionFiles] = await executeSQL<{ entries: number }>('SELECT cardinality(file_ids) AS entries FROM public.version_files WHERE app_version_id = $1', [version.id])
    expect(versionFiles?.entries).toBe(2)
  })

  it('rejects mixed legacy and receipt manifest entries atomically', async () => {
    const name = `${BUNDLE_NAME}-mixed-receipts`
    const version = await createUploadVersion('r2-direct', name)
    const manifest = manifestEntries(version.owner_org)
    manifest[0]!.file_size_receipt = await legacyManifestSizeReceipt(MANIFEST_SIZE_RECEIPT_SECRET, manifest[0]!.s3_path, 321)

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ app_id: APP_ID, name, manifest }),
    })

    expect(response.status).toBe(400)
    const rows = await executeSQL('SELECT id FROM public.manifest WHERE app_version_id = $1', [version.id])
    expect(rows).toHaveLength(0)
  })

  it('rejects receipts signed with the unrelated API secret', async () => {
    const name = `${BUNDLE_NAME}-api-secret`
    const version = await createUploadVersion('r2-direct', name)
    const manifest = await Promise.all(manifestEntries(version.owner_org).map(async entry => ({
      ...entry,
      file_size_receipt: await legacyManifestSizeReceipt(API_SECRET, entry.s3_path, 321),
    })))

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: { 'Content-Type': 'application/json', 'Authorization': APIKEY_TEST_ALL },
      body: JSON.stringify({ app_id: APP_ID, name, manifest }),
    })

    expect(response.status).toBe(400)
    const rows = await executeSQL('SELECT id FROM public.manifest WHERE app_version_id = $1', [version.id])
    expect(rows).toHaveLength(0)
  })

  it('rejects paths outside the app prefix and blocks r2-direct manifest jsonb writes', async () => {
    const otherBundle = `${BUNDLE_NAME}-legacy`
    const { data: version, error } = await getSupabaseClient()
      .from('app_versions')
      .insert({
        app_id: APP_ID,
        name: otherBundle,
        checksum: randomUUID().replaceAll('-', ''),
        owner_org: ORG_ID,
        user_id: USER_ID,
        storage_provider: 'r2-direct',
        deleted: false,
      })
      .select('id, owner_org')
      .single()
    expect(error).toBeNull()

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: otherBundle,
        manifest: [{
          file_name: 'evil.js',
          s3_path: 'orgs/other-org/apps/com.evil/delta/x_evil.js',
          file_hash: 'evil',
        }],
      }),
    })
    expect(response.status).toBe(400)

    await expect(executeSQL(
      `UPDATE public.app_versions
       SET storage_provider = 'r2',
           manifest = ARRAY[
             ROW('legacy.html', $2, 'legacyhash')::public.manifest_entry
           ],
           updated_at = now()
       WHERE id = $1`,
      [version!.id, `orgs/${version!.owner_org}/apps/${APP_ID}/delta/legacy_legacy.html`],
    )).rejects.toThrow(/r2_direct_manifest_jsonb/)

    const legit = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: otherBundle,
        manifest: [{
          file_name: 'legacy.html',
          s3_path: `orgs/${version!.owner_org}/apps/${APP_ID}/delta/legacy_legacy.html`,
          file_hash: 'legacyhash',
        }],
      }),
    })
    expect(legit.status).toBe(200)
    const legitJson = await legit.json() as { status: string, inserted: number }
    expect(legitJson.status).toBe('ok')
    expect(legitJson.inserted).toBe(1)

    const { data: rows, error: rowsErr } = await getSupabaseClient()
      .from('manifest')
      .select('file_name')
      .eq('app_version_id', version!.id)

    expect(rowsErr).toBeNull()
    expect(rows?.map(row => row.file_name)).toEqual(['legacy.html'])
  })

  it('rejects finalized versions that have no manifest rows yet', async () => {
    const finalizedName = `${BUNDLE_NAME}-final`
    const { data: finalized } = await getSupabaseClient()
      .from('app_versions')
      .insert({
        app_id: APP_ID,
        name: finalizedName,
        checksum: randomUUID().replaceAll('-', ''),
        owner_org: ORG_ID,
        user_id: USER_ID,
        storage_provider: 'r2',
        deleted: false,
      })
      .select('owner_org')
      .single()

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: finalizedName,
        manifest: manifestEntries(finalized!.owner_org),
      }),
    })

    expect(response.status).toBe(400)
    const json = await response.json() as { error: string }
    expect(json.error).toBe('error_version_already_finalized')
  })

  it('rejects manifests larger than 10,000 entries', async () => {
    const oversizedName = `${BUNDLE_NAME}-too-large`
    const { data: version, error } = await getSupabaseClient()
      .from('app_versions')
      .insert({
        app_id: APP_ID,
        name: oversizedName,
        checksum: randomUUID().replaceAll('-', ''),
        owner_org: ORG_ID,
        user_id: USER_ID,
        storage_provider: 'r2-direct',
        deleted: false,
      })
      .select('owner_org')
      .single()
    expect(error).toBeNull()

    const prefix = `orgs/${version!.owner_org}/apps/${APP_ID}/delta`
    const oversized = Array.from({ length: 10_001 }, (_, i) => ({
      file_name: `f${i}.js`,
      s3_path: `${prefix}/h${i}_f${i}.js`,
      file_hash: `h${i}`,
    }))

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: oversizedName,
        manifest: oversized,
      }),
    })

    expect(response.status).toBe(400)
    const json = await response.json() as { error: string, max?: number, count?: number }
    expect(json.error).toBe('error_manifest_too_large')
  })

  it('rejects missing versions and non-uploadable storage providers', async () => {
    const missing = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: `${BUNDLE_NAME}-does-not-exist`,
        manifest: manifestEntries(ORG_ID),
      }),
    })
    expect(missing.status).toBe(404)
    const missingJson = await missing.json() as { error: string }
    expect(missingJson.error).toBe('error_version_not_found')

    const externalName = `${BUNDLE_NAME}-external`
    const { data: external } = await getSupabaseClient()
      .from('app_versions')
      .insert({
        app_id: APP_ID,
        name: externalName,
        checksum: randomUUID().replaceAll('-', ''),
        owner_org: ORG_ID,
        user_id: USER_ID,
        storage_provider: 'external',
        external_url: 'https://example.com/bundle.zip',
        deleted: false,
      })
      .select('owner_org')
      .single()

    const response = await fetchTestRequest(getEndpointUrl('/private/set_manifest'), {
      method: 'POST',
      retryUnsafe: true,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': APIKEY_TEST_ALL,
      },
      body: JSON.stringify({
        app_id: APP_ID,
        name: externalName,
        manifest: manifestEntries(external!.owner_org),
      }),
    })
    expect(response.status).toBe(400)
    const json = await response.json() as { error: string }
    expect(json.error).toBe('error_version_not_uploadable')
  })
})
