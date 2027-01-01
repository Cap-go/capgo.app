import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { getBundleUrl, getManifestUrl } from '../utils/downloadUrl.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { checkPermission } from '../utils/rbac.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { getDownloadBundle, listDownloadManifest } from './queries.generated.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

interface DataDownload {
  app_id: string
  storage_provider: string
  user_id?: string
  id: number
  isManifest?: boolean
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe); `active`: paying orgs over their plan can still download.
const billingGate = orgBillingGate()

app.use('/', useCors)

app.post('/', middlewareAuth, billingGate, async (c) => {
  const body = await parseBody<DataDownload>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post download link body', body })
  const authorization = c.get('authorization')
  if (!authorization)
    throw simpleError('cannot_find_authorization', 'Cannot find authorization')

  // Get current user ID from JWT
  const authContext = c.get('auth')
  if (!authContext?.userId)
    throw simpleError('not_authorized', 'Not authorized')

  const userId = authContext.userId

  // Auth context is already set by middlewareAuth
  if (!(await checkPermission(c, 'app.read_bundles', { appId: body.app_id })))
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: body.app_id })

  // Authenticated context - RLS will enforce access based on JWT
  let bundle: { id: number, r2_path: string | null, checksum: string | null, manifest_checksum: string | null, manifest_count: number, owner_created_by: string | null } | null = null
  let getBundleError: unknown = null
  try {
    const row = await withRlsContext(c, authPrincipal(c), client => getDownloadBundle.run(client, {
      appId: body.app_id,
      versionId: body.id,
    }))
    if (!row)
      throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
    bundle = { ...row, id: Number(row.id) }
  }
  catch (error) {
    getBundleError = error
  }

  const ownerOrg = bundle?.owner_created_by

  if (getBundleError) {
    throw simpleError('cannot_get_bundle', 'Cannot get bundle', { getBundleError })
  }

  if (!bundle || !ownerOrg) {
    throw simpleError('cannot_get_owner_org', 'Cannot get owner org', { bundle })
  }

  if (body.isManifest) {
    let manifest: { file_name: string, file_hash: string, s3_path: string }[] = []
    let getManifestError: unknown = null
    try {
      // Bound this read at the CLI upload limit (MAX_MANIFEST_ENTRIES).
      const rows = await withRlsContext(c, authPrincipal(c), client => listDownloadManifest.run(client, {
        appVersionId: bundle.id,
      }))
      manifest = rows.map(row => ({
        file_name: row.file_name,
        file_hash: row.file_hash ?? '',
        s3_path: row.s3_path ?? '',
      }))
    }
    catch (error) {
      getManifestError = error
    }

    if (getManifestError) {
      throw simpleError('cannot_get_manifest', 'Cannot get manifest', { getManifestError })
    }
    const manifestEntries = getManifestUrl(c, bundle.id, manifest, userId, !!bundle.manifest_checksum)
    if (bundle.manifest_checksum && (!manifestEntries.length || manifestEntries.length !== bundle.manifest_count))
      throw simpleError('cannot_get_manifest', 'Incomplete checksummed manifest')
    return c.json({ manifest: manifestEntries, manifest_checksum: bundle.manifest_checksum ?? undefined })
  }
  else {
    const url = await getBundleUrl(c, bundle.r2_path, userId, bundle.checksum ?? '')
    if (!url)
      throw simpleError('cannot_get_bundle_url', 'Cannot get bundle url')

    return c.json({ url })
  }
})
