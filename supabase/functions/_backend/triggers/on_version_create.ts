import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { purgeOnPremCache } from '../utils/cloudflare_cache_purge.ts'
import { purgeUpdatesCache } from '../utils/purgeUpdatesCache.ts'
import { BRES, middlewareAPISecret, simpleError, triggerValidator } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { sendEmailToOrgMembers } from '../utils/org_email_notifications.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
import { sendEventToTracking } from '../utils/tracking.ts'
import { backgroundTask } from '../utils/utils.ts'
import { shouldSkipVersionNotifications } from '../utils/version_notifications.ts'
import { updateAppLastVersion } from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, triggerValidator('app_versions', 'INSERT'), async (c) => {
  const record = c.get('webhookBody') as Database['public']['Tables']['app_versions']['Row']
  cloudlog({ requestId: c.get('requestId'), message: 'record', record })

  if (!record.id) {
    cloudlog({ requestId: c.get('requestId'), message: 'No id' })
    throw simpleError('no_id', 'No id', { record })
  }

  let shouldSkipNotifications = false

  if (await shouldSkipVersionNotifications(c, record.app_id, record.id)) {
    cloudlog({ requestId: c.get('requestId'), message: 'Demo or removed version, skipping bundle tracking and email notifications' })
    shouldSkipNotifications = true
  }

  let pg: PgClient | undefined
  try {
    pg = await getPgClient(c)
    await updateAppLastVersion.run(pg, { lastVersion: record.name, appId: record.app_id, ownerOrg: record.owner_org })
  }
  catch (errorUpdate) {
    cloudlog({ requestId: c.get('requestId'), message: 'errorUpdate', errorUpdate })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }

  await backgroundTask(c, Promise.all([
    purgeOnPremCache(c, record.app_id),
    purgeUpdatesCache(c, record.app_id),
  ]))

  if (!shouldSkipNotifications) {
    await sendEventToTracking(c, {
      channel: 'bundle-created',
      event: 'Bundle Created',
      user_id: record.owner_org,
      groups: { organization: record.owner_org },
      tags: {
        app_id: record.app_id,
        bundle_name: record.name,
      },
    })
    const pgClient = await getPgClient(c, true)
    const pgDb = getPgExecutor(pgClient)
    try {
      await backgroundTask(c, sendEmailToOrgMembers(c, 'bundle:created', 'bundle_created', {
        org_id: record.owner_org,
        app_id: record.app_id,
        bundle_name: record.name,
        bundle_id: record.id,
      }, record.owner_org, pgDb))
    }
    finally {
      closeClient(c, pgClient)
    }
  }

  return c.json(BRES)
})
