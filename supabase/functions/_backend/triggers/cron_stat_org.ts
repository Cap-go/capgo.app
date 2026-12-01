import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, parseBody, simpleError } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getDrizzleClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { checkPlanStatusOnly } from '../utils/plans.ts'

interface OrgToGet {
  orgId?: string
  customerId?: string
  statsTargetAt?: string
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const body = await parseBody<OrgToGet>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post cron_stat_org body', body })
  if (!body.orgId)
    throw simpleError('no_orgId', 'No orgId', { body })

  // `checkPlanStatusOnly()` may refresh the org metrics cache through
  // `get_plan_usage_and_fit_uncached()`, so this path must use a write-capable
  // transaction instead of a read-only pool.
  const pgClient = await getPgClient(c, false)
  const drizzleClient = getDrizzleClient(pgClient)
  try {
    try {
      await checkPlanStatusOnly(c, body.orgId, drizzleClient)
    }
    catch (error) {
      cloudlog({ requestId: c.get('requestId'), message: 'checkPlanStatusOnly failed', orgId: body.orgId, error })
      throw error
    }

    // In a transaction: Hyperdrive can answer a bare SELECT of a writing function
    // from its query cache without running it.
    await withPgTransaction(pgClient, tx => tx.query(
      'SELECT public.mark_org_stats_refreshed($1, $2::timestamp without time zone)',
      [body.orgId, body.statsTargetAt ?? null],
    ))
    cloudlog({
      requestId: c.get('requestId'),
      message: 'org stats refresh marked complete',
      orgId: body.orgId,
      statsTargetAt: body.statsTargetAt,
    })

    return c.json(BRES)
  }
  finally {
    closeClient(c, pgClient)
  }
})
