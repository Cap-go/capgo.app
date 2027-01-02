import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { ManifestPersistEntry } from '../utils/manifest_persist.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { BRES, parseBody, quickError, simpleError } from '../utils/hono.ts'
import { middlewareKey } from '../utils/hono_middleware.ts'
import { cloudlog } from '../utils/logging.ts'
import { MAX_FILE_HASH_LENGTH, MAX_FILE_NAME_LENGTH, MAX_MANIFEST_ENTRIES, MAX_S3_PATH_LENGTH, validManifestChecksum } from '../utils/manifest_limits.ts'
import { persistVersionManifestEntries } from '../utils/manifest_persist.ts'
import { getManifestReceiptBucket, verifyManifestSizeReceiptFacts } from '../utils/manifest_size_receipt.ts'
import { checkPermission } from '../utils/rbac.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { apikeyPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { getEnv } from '../utils/utils.ts'
import { requirePreviewVersionOwnership } from '../utils/preview_version_ownership.ts'
import { appByAppId } from '../utils/shared_queries/lookups.ts'
import { checkVersionManifestExists, findSetManifestVersion, getDownloadBundle } from './queries.generated.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

interface DataSetManifest {
  app_id: string
  name: string
  manifest?: ManifestPersistEntry[]
  manifest_checksum?: string
}

// Same shape as the PostgREST `.single()` error.
function singleRowError(rows: number) {
  return { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows} rows` }
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe); new storage needs a plan that fits (`good_plan`).
const billingGate = orgBillingGate({ mode: 'good_plan' })

app.post('/', middlewareKey(), billingGate, async (c) => {
  const body = await parseBody<DataSetManifest>(c)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'post set_manifest body',
    app_id: body.app_id,
    name: body.name,
    manifest_entries: Array.isArray(body.manifest) ? body.manifest.length : 0,
  })

  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const capgkey = c.get('capgkey') as string

  if (!body.app_id)
    return quickError(400, 'error_app_id_missing', 'Error app_id missing', { body })
  if (!body.name)
    return quickError(400, 'error_bundle_name_missing', 'Error bundle name missing', { body })
  if (!Array.isArray(body.manifest) || body.manifest.length === 0)
    return quickError(400, 'error_manifest_missing', 'Error manifest missing or empty', { body })
  if (body.manifest.length > MAX_MANIFEST_ENTRIES) {
    return quickError(400, 'error_manifest_too_large', `Delta manifests are limited to ${MAX_MANIFEST_ENTRIES} files (got ${body.manifest.length}). Use a full zip upload (--no-delta) or reduce files in the web build.`, {
      max: MAX_MANIFEST_ENTRIES,
      count: body.manifest.length,
    })
  }

  if (!(await checkPermission(c, 'app.upload_bundle', { appId: body.app_id })))
    return quickError(401, 'not_authorized', 'You can\'t access this app', { app_id: body.app_id })

  // Both reads run as the API key; a failed read ends the lookup (nothing is written here).
  const lookup = await withRlsContext(c, apikeyPrincipal(c, capgkey), async (client) => {
    const appRow = await Promise.resolve()
      .then(() => appByAppId(body.app_id).run(client))
      .then(rows => rows[0] ?? null)
      .catch((error: unknown) => ({ error }))
    if (!appRow || 'error' in appRow)
      return { errorApp: appRow && 'error' in appRow ? appRow.error : singleRowError(0) }
    const versionRow = await findSetManifestVersion.run(client, {
      name: body.name,
      appId: body.app_id,
    }).catch((error: unknown) => ({ error }))
    if (!versionRow || 'error' in versionRow)
      return { appRow, errorVersion: versionRow && 'error' in versionRow ? versionRow.error : singleRowError(0) }
    return { appRow, version: { ...versionRow, id: Number(versionRow.id) } }
  })
  const appRow = lookup.appRow
  if (!appRow)
    return quickError(404, 'app_not_found', 'Error App not found', { errorApp: lookup.errorApp })
  const version = lookup.version
  if (!version)
    return quickError(404, 'error_version_not_found', 'Error Version not found', { errorVersion: lookup.errorVersion })
  await requirePreviewVersionOwnership(c, version.id)

  const s3PathPrefix = `orgs/${appRow.owner_org}/apps/${appRow.app_id}/`
  const invalidEntry = body.manifest.find(entry =>
    !entry?.file_name
    || !entry?.file_hash
    || !entry?.s3_path
    || entry.file_name.length > MAX_FILE_NAME_LENGTH
    || entry.file_hash.length > MAX_FILE_HASH_LENGTH
    || entry.s3_path.length > MAX_S3_PATH_LENGTH
    || !entry.s3_path.startsWith(s3PathPrefix),
  )
  if (invalidEntry) {
    return quickError(400, 'error_manifest_invalid', 'Manifest entries must include file_name, file_hash, and an s3_path under this app', {
      app_id: body.app_id,
      s3_path_prefix: s3PathPrefix,
    })
  }

  if (body.manifest_checksum !== undefined && !validManifestChecksum(body.manifest_checksum))
    return quickError(400, 'error_manifest_checksum_invalid', 'Invalid manifest checksum')

  const receiptMode = body.manifest.some(entry => entry.file_size_receipt != null)
  let trustFileSizes = false
  if (receiptMode) {
    if (body.manifest.some(entry => typeof entry.file_size_receipt !== 'string' || entry.file_size_receipt.length > 128))
      return quickError(400, 'error_manifest_size_receipt_invalid', 'Every manifest entry must include a valid size receipt')
    const receiptFacts = await verifyManifestSizeReceiptFacts(getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET'), getManifestReceiptBucket(getEnv(c, 'ENV_NAME')), body.manifest.map(entry => ({ path: entry.s3_path!, receipt: entry.file_size_receipt! })))
    if (!receiptFacts)
      return quickError(400, 'error_manifest_size_receipt_invalid', 'Manifest size receipt verification failed')
    body.manifest = body.manifest.map((entry, index) => ({ ...entry, file_size: receiptFacts[index].size }))
    trustFileSizes = true
  }

  // Read back the committed value, including on retries where an earlier
  // request may have stored a different manifest. Legacy uploads need no read.
  const signatureReceipt = async () => {
    const checksum = body.manifest_checksum
    if (!checksum?.startsWith('mldsa65:'))
      return {}
    const stored = await withRlsContext(c, apikeyPrincipal(c, capgkey), client => getDownloadBundle.run(client, {
      appId: body.app_id,
      versionId: version.id,
    }))
    return { manifest_checksum: stored?.manifest_checksum === checksum ? checksum : undefined }
  }

  // After storage_provider flips to r2, only idempotent retries are allowed.
  if (version.storage_provider === 'r2') {
    let hasExistingEntries = false
    const pg = await getPgClient(c)
    try {
      const existing = await checkVersionManifestExists.run(pg, { appVersionId: version.id })
      hasExistingEntries = existing !== null
    }
    catch (existingError) {
      throw simpleError('error_set_manifest', 'Failed to check existing manifest', { existingError })
    }
    finally {
      closeClient(c, pg)
    }
    if (!hasExistingEntries) {
      return quickError(400, 'error_version_already_finalized', 'Version upload already finalized without a direct manifest write window', {
        storage_provider: version.storage_provider,
      })
    }
    return c.json({ ...BRES, ...await signatureReceipt(), inserted: 0, alreadyPresent: true })
  }

  if (version.storage_provider !== 'r2-direct') {
    return quickError(400, 'error_version_not_uploadable', 'Version is not in an uploadable state', {
      storage_provider: version.storage_provider,
    })
  }

  try {
    const result = await persistVersionManifestEntries(
      c,
      { id: version.id, app_id: version.app_id },
      body.manifest,
      { s3PathPrefix, trustFileSizes, manifestChecksum: body.manifest_checksum },
    )

    cloudlog({
      requestId: c.get('requestId'),
      message: 'set_manifest done',
      version_id: version.id,
      inserted: result.inserted,
      alreadyPresent: result.alreadyPresent,
      apikeyId: apikey?.id,
    })

    return c.json({
      ...BRES,
      ...await signatureReceipt(),
      inserted: result.inserted,
      alreadyPresent: result.alreadyPresent,
    })
  }
  catch (error) {
    throw simpleError('error_set_manifest', 'Failed to set manifest', { error })
  }
})
