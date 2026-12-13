import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import type { BentoTrackingPayload } from '../utils/tracking.ts'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { Hono } from 'hono/tiny'
import { buildAppCreatedTrackingIdentity, buildAppCreatorEventDetails } from '../utils/app_creator.ts'
import { createIfNotExistStoreInfo } from '../utils/cloudflare.ts'
import { purgeOnPremCache } from '../utils/cloudflare_cache_purge.ts'
import { BRES, middlewareAPISecret, simpleError, triggerValidator } from '../utils/hono.ts'
import { cleanStoredImageMetadata } from '../utils/image.ts'
import { cloudlog } from '../utils/logging.ts'
import { buildOnboardingIntentBentoEventData, parseOrgOnboardingIntent } from '../utils/org_onboarding_intent.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
import { sendEventToTracking } from '../utils/tracking.ts'
import { backgroundTask } from '../utils/utils.ts'

export const app = new Hono<MiddlewareKeyVariables>()

interface OrgRow {
  name: string
  website: string | null
  onboarding: Database['public']['Tables']['orgs']['Row']['onboarding']
}

async function getOrg(c: Context<MiddlewareKeyVariables>, orgId: string): Promise<{ data: OrgRow | null, error: unknown }> {
  const pg = await getPgClient(c)
  try {
    const { rows } = await pg.query<OrgRow>('SELECT name, website, onboarding FROM public.orgs WHERE id = $1', [orgId])
    return { data: rows[0] ?? null, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
  finally {
    closeClient(c, pg)
  }
}

app.post('/', middlewareAPISecret, triggerValidator('apps', 'INSERT'), async (c) => {
  const record = c.get('webhookBody') as Database['public']['Tables']['apps']['Row']
  cloudlog({ requestId: c.get('requestId'), message: 'record', record })

  if (!record.id) {
    cloudlog({ requestId: c.get('requestId'), message: 'No id' })
    throw simpleError('no_id', 'No id', { record })
  }

  // The app_versions table uses a DB trigger (auto_owner_org_by_app_id) that derives owner_org
  // from apps.app_id. If the app is deleted before this async trigger runs, inserting default
  // versions will fail with a NOT NULL violation. Always re-check that the app still exists.
  const pg = await getPgClient(c, true)
  const pgDb = getPgExecutor(pg)
  let appExists = false
  let ownerOrg: string | undefined
  try {
    const rows = await pgDb.execute<ReyloRows['on_app_create.rows']>(sql`
      SELECT apps.owner_org
      FROM public.apps
      WHERE (apps.id = ${record.id} OR apps.app_id = ${record.app_id})
      LIMIT 1
    `).then(result => result.rows)
    appExists = rows.length > 0
    ownerOrg = rows[0]?.owner_org ?? undefined
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'Error fetching app owner_org', error, appId: record.id, app_id: record.app_id })
  }
  finally {
    closeClient(c, pg)
  }

  // If the app no longer exists (deleted between INSERT and async trigger processing), skip
  // all side effects. Still validate the org exists to keep the "error cases" contract.
  if (!appExists) {
    ownerOrg = ownerOrg ?? (record.owner_org ?? undefined)
    if (!ownerOrg) {
      cloudlog({ requestId: c.get('requestId'), message: 'App missing and no owner_org in webhook payload, skipping', record })
      return c.json(BRES)
    }

    const { data, error } = await getOrg(c, ownerOrg)
    if (error || !data) {
      // In prod, INSERT triggers are processed async via PGMQ; the app (and even org)
      // may be deleted before the queued handler runs. If this handler was invoked
      // by the queue consumer, skip instead of retrying forever / alerting.
      const cfId = c.req.header('x-capgo-cf-id')
      if (cfId) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'App missing and org missing during queued trigger processing, skipping',
          ownerOrg,
          app_id: record.app_id,
          cfId,
          error,
        })
        return c.json(BRES)
      }

      throw simpleError('error_fetching_organization', 'Error fetching organization', { error })
    }

    cloudlog({ requestId: c.get('requestId'), message: 'App missing, skipping onboarding and default versions', record })
    return c.json(BRES)
  }

  // Check if this is a demo app - skip onboarding emails and store info for demo apps
  const isDemo = record.need_onboarding === true
  const isPendingOnboarding = record.need_onboarding === true
  if (isDemo) {
    cloudlog({ requestId: c.get('requestId'), message: 'Demo app detected, skipping onboarding emails and store info' })
  }
  else if (isPendingOnboarding) {
    cloudlog({ requestId: c.get('requestId'), message: 'Pending onboarding app detected, skipping onboarding emails and store info until CLI completes', app_id: record.app_id })
  }

  // Can't proceed with onboarding/default versions without an org id.
  if (!ownerOrg) {
    cloudlog({ requestId: c.get('requestId'), message: 'App missing or no owner_org, skipping onboarding and default versions', record })
    return c.json(BRES)
  }

  let appCreatedBentoEvent: BentoTrackingPayload | undefined
  if (!isDemo && !isPendingOnboarding) {
    const creatorDetails = buildAppCreatorEventDetails(record.onboarding)
    appCreatedBentoEvent = await getOrg(c, ownerOrg)
      .then(({ data, error }) => {
        if (error || !data) {
          throw simpleError('error_fetching_organization', 'Error fetching organization', { error })
        }

        const onboardingIntent = parseOrgOnboardingIntent(data.onboarding)
        return {
          cron: '* * * * *',
          event: 'app:created',
          preferenceKey: 'onboarding' as const,
          uniqId: `app:created:${record.app_id}`,
          data: {
            ...buildOnboardingIntentBentoEventData(c, onboardingIntent, {
              id: ownerOrg,
              name: data.name,
              website: data.website,
            }),
            app_name: record.name,
            ...creatorDetails,
          },
        }
      })
  }

  const trackingIdentity = buildAppCreatedTrackingIdentity(record.onboarding, ownerOrg)
  await sendEventToTracking(c, {
    bento: appCreatedBentoEvent,
    channel: 'app-created',
    event: isDemo ? 'Demo App Created' : isPendingOnboarding ? 'Onboarding App Created' : 'App Created',
    sentToBento: Boolean(appCreatedBentoEvent),
    user_id: trackingIdentity.user_id,
    groups: { organization: ownerOrg },
    // Event-only properties: the distinct_id is now a real user, so don't $set app fields on the person.
    nonPersonTags: {
      app_id: record.app_id,
      is_demo: isDemo ? 'true' : 'false',
      need_onboarding: isPendingOnboarding ? 'true' : 'false',
      source: trackingIdentity.source,
    },
  })

  // Purge on-prem cache for this app to clear any stale responses
  await backgroundTask(c, purgeOnPremCache(c, record.app_id))
  if (record.icon_url && record.owner_org) {
    // Moves an icon a pre-8.90.1 CLI wrote to Supabase Storage into R2, then strips metadata.
    await backgroundTask(c, cleanStoredImageMetadata(c, record.icon_url, { orgId: record.owner_org, appId: record.app_id })
      .catch(error => cloudlog({ requestId: c.get('requestId'), message: 'app icon import failed', error, app_id: record.app_id })))
  }
  // Skip onboarding emails for demo apps
  if (!isDemo && !isPendingOnboarding) {
    await backgroundTask(c, createIfNotExistStoreInfo(c, {
      app_id: record.app_id,
      updates: 1,
      onprem: true,
      capacitor: true,
      capgo: true,
    }))
  }

  return c.json(BRES)
})
