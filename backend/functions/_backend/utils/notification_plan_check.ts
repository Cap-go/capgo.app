import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { getAppByIdWithPlan } from '../plugin_runtime/queries.generated.ts'
import { utcTodayDateString } from '../plugin_runtime/utils/plan_sql.ts'
import { cloudlogErr, serializeError } from './logging.ts'

/** Payment notices that are stale once the org has a valid plan again. */
export const PLAN_RECHECK_EVENTS: ReadonlySet<string> = new Set(['org:missing_payment'])

/**
 * Queued plugin notifications are delivered after the request that enqueued them,
 * and can wait in KV for up to 7 days. A payment notice must not go out once the
 * org has paid in the meantime, so delivery re-reads the plan from Postgres.
 *
 * Pass a primary (write) client: a replica or cache can lag the payment, which is
 * the stale read this recheck exists to avoid. Runs inside an explicit read-only
 * transaction so Hyperdrive never serves the recheck from its read query cache.
 * Returns true only when the app's org currently has a valid plan under the
 * strictest check (both usage flags clear). Any lookup problem returns false so
 * the notice keeps its previous behavior and is still delivered.
 */
export async function isOrgPlanStillValid(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  orgId: string,
  appId: string,
): Promise<boolean> {
  try {
    const app = await pgDb.transaction(
      tx => getAppByIdWithPlan.run(tx, { todayDate: utcTodayDateString(), checkMau: true, checkStorage: true, appId }),
      { accessMode: 'read only' },
    )
    // The app may have moved to another org since the notice was queued: that org's plan says nothing here.
    return app?.owner_org === orgId && app.plan_valid === true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification plan recheck failed', orgId, appId, error: serializeError(error) })
    return false
  }
}
