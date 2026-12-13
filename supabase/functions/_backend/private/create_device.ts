import type { ReyloRows } from '../reylo.generated.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { BRES, parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
import { checkPermission } from '../utils/rbac.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { createStatsDevices } from '../utils/stats.ts'

const bodySchema = z.object({
  device_id: z.uuid(),
  app_id: z.string(),
  org_id: z.uuid(),
  platform: z.enum(['ios', 'android']),
  version_name: z.string(),
})

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

interface CreateDeviceBody {
  device_id: string
  app_id: string
  org_id: string
  platform: string
  version_name: string
}

app.post('/', middlewareAuth(), async (c) => {
  const auth = c.get('auth')!

  const body = await parseBody<CreateDeviceBody>(c)
  const parsedBodyResult = safeParseSchema(bodySchema, body)
  if (!parsedBodyResult.success) {
    throw simpleError('invalid_json_body', 'Invalid JSON body', { body, parsedBodyResult })
  }

  const safeBody = parsedBodyResult.data
  const normalizedOrgId = safeBody.org_id.toLowerCase()

  let appOwnerOrg: string | null = null
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const pgDb = getPgExecutor(pgClient)
    const appResult = await pgDb.execute<ReyloRows['create_device.appResult']>(sql`
      SELECT apps.owner_org AS "ownerOrg"
      FROM public.apps
      WHERE apps.app_id = ${safeBody.app_id}
      LIMIT 1
    `).then(result => result.rows)
    appOwnerOrg = appResult[0]?.ownerOrg ?? null
  }
  catch (error) {
    throw simpleError('internal_db_error', 'Cannot get app', { error, appId: safeBody.app_id })
  }
  finally {
    if (pgClient) {
      closeClient(c, pgClient)
    }
  }

  if (!appOwnerOrg) {
    return quickError(404, 'app_not_found', 'App not found', { app_id: safeBody.app_id })
  }

  if (appOwnerOrg.toLowerCase() !== normalizedOrgId) {
    return quickError(401, 'not_authorized', 'Not authorized', { userId: auth.userId, appId: safeBody.app_id, orgId: normalizedOrgId })
  }

  if (!(await checkPermission(c, 'app.manage_devices', { orgId: appOwnerOrg, appId: safeBody.app_id }))) {
    return quickError(401, 'not_authorized', 'Not authorized', { userId: auth.userId, appId: safeBody.app_id })
  }

  await createStatsDevices(c, {
    app_id: safeBody.app_id,
    device_id: safeBody.device_id,
    version_name: safeBody.version_name,
    platform: safeBody.platform,
    plugin_version: '0.0.0',
    os_version: '0.0.0',
    version_build: '0.0.0',
    custom_id: '',
    is_prod: true,
    is_emulator: false,
    updated_at: new Date().toISOString(),
  }, { includeRequestCountry: false })

  return c.json(BRES)
})
