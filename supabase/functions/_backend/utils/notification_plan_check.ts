import type { Context } from 'hono'
import type { getDrizzleClient } from './pg.ts'
import { and, eq } from 'drizzle-orm'
import { cloudlogErr, serializeError } from './logging.ts'
import { buildPlanValidationExpression } from './pg.ts'
import * as schema from './postgres_schema.ts'

/**
 * Queued plugin notifications are delivered after the request that enqueued them,
 * and can wait in KV for up to 7 days. A payment notice must not go out once the
 * org has paid in the meantime, so delivery re-reads the plan from Postgres.
 *
 * Returns true only when the app's org currently has a valid plan under the
 * strictest check (both usage flags clear). Any lookup problem returns false so
 * the notice keeps its previous behavior and is still delivered.
 */
export async function isOrgPlanStillValid(
  c: Context,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  orgId: string,
  appId: string,
): Promise<boolean> {
  try {
    const rows = await drizzleClient
      .select({ plan_valid: buildPlanValidationExpression(['mau', 'storage'], schema.apps.owner_org) })
      .from(schema.apps)
      .where(and(eq(schema.apps.app_id, appId), eq(schema.apps.owner_org, orgId)))
      .limit(1)
    return rows[0]?.plan_valid === true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification plan recheck failed', orgId, appId, error: serializeError(error) })
    return false
  }
}
