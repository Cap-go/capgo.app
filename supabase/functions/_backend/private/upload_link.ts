import type { ReyloRows } from '../reylo.generated.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { parseBody, quickError, simpleError } from '../utils/hono.ts'
import { middlewareKey } from '../utils/hono_middleware.ts'
import { cloudlog } from '../utils/logging.ts'
import { checkPermission } from '../utils/rbac.ts'
import { s3 } from '../utils/s3.ts'
import { apikeyPrincipal, queryJson, withRlsContext } from '../utils/pg_rls.ts'
import { sendEventToTracking } from '../utils/tracking.ts'

interface DataUpload {
  name: string
  app_id: string
  version?: number
}

// Same shape as the PostgREST `.single()` error.
function singleRowError(rows: number) {
  return { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows} rows` }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareKey(), async (c) => {
  const body = await parseBody<DataUpload>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post upload link body', body })
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']
  const capgkey = c.get('capgkey') as string
  cloudlog({
    requestId: c.get('requestId'),
    message: 'apikey context',
    apikeyId: apikey.id,
    userId: apikey.user_id,
  })
  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'app.upload_bundle', { appId: body.app_id }))) {
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: body.app_id })
  }

  // Both reads run as the API key; a failed read ends the lookup (nothing is written here).
  const lookup = await withRlsContext(c, apikeyPrincipal(c, capgkey), async (client) => {
    const apps = await queryJson<ReyloRows['json.private_upload_link.apps']>(client, 'SELECT app_id, owner_org FROM public.apps WHERE app_id = $1 LIMIT 2', [body.app_id])
      .catch((error: unknown) => ({ error }))
    if ('error' in apps || apps.length !== 1)
      return { errorApp: 'error' in apps ? apps.error : singleRowError(apps.length) }
    const versions = await queryJson<ReyloRows['json.private_upload_link.versions']>(
      client,
      `SELECT id, name FROM public.app_versions
      WHERE name = $1 AND app_id = $2 AND storage_provider = 'r2-direct' AND user_id = $3
      LIMIT 2`,
      [body.name, body.app_id, apikey.user_id],
    ).catch((error: unknown) => ({ error }))
    if ('error' in versions || versions.length !== 1)
      return { app: apps[0], errorVersion: 'error' in versions ? versions.error : singleRowError(versions.length) }
    return { app: apps[0], version: versions[0] }
  })
  if (!lookup.app) {
    return quickError(404, 'error_app_not_found', 'Error App not found', { errorApp: lookup.errorApp })
  }
  const app = lookup.app
  if (!lookup.version) {
    return quickError(404, 'error_version_not_found', 'Error App or Version not found', { errorVersion: lookup.errorVersion })
  }
  const version = lookup.version

  // orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/ee.forgr.capacitor_go/11.zip
  const filePath = `orgs/${app.owner_org}/apps/${app.app_id}/${version.name}.zip`
  cloudlog({ requestId: c.get('requestId'), message: 'filePath', filePath })
  // check if app version exist

  cloudlog({ requestId: c.get('requestId'), message: 's3.checkIfExist', filePath })

  // check if object exist in r2
  const exist = await s3.checkIfExist(c, filePath)
  if (exist) {
    throw simpleError('error_already_exist', 'Error already exist', { exist })
  }

  const url = await s3.getUploadUrl(c, filePath)
  if (!url) {
    throw simpleError('cannot_get_upload_link', 'Cannot get upload link')
  }

  await sendEventToTracking(c, {
    channel: 'upload-get-link',
    event: 'Upload via single file',
    user_id: app.owner_org,
    groups: { organization: app.owner_org },
  })

  cloudlog({ requestId: c.get('requestId'), message: 'upload link generated', filePath })
  const response = { url }

  let changeError: unknown = null
  try {
    await withRlsContext(c, apikeyPrincipal(c, capgkey), client => client.query('UPDATE public.app_versions SET r2_path = $1 WHERE id = $2', [filePath, version.id]))
  }
  catch (error) {
    changeError = error
  }

  if (changeError) {
    throw simpleError('cannot_update_supabase', 'Cannot update supabase', { changeError })
  }

  return c.json(response)
})
