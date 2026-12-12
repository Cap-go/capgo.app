import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, parseBody, simpleError } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getDrizzleClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { isFreshPgClientRetryError } from '../utils/pg_errors.ts'
import { checkPlanStatusOnly } from '../utils/plans.ts'
import { retryWithBackoff } from '../utils/retry.ts'

interface OrgToGet {
  orgId?: string
  customerId?: string
  statsTargetAt?: string
}

interface RetryablePgClientHolder {
  client: PgClient | undefined
  ownsClient: boolean
}

const STAT_ORG_RETRY_ATTEMPTS = 3
const STAT_ORG_RETRY_DELAY_MS = 500

async function runStepWithFreshPgClientRetry(
  c: Context<MiddlewareKeyVariables>,
  holder: RetryablePgClientHolder,
  step: (client: PgClient) => Promise<void>,
): Promise<void> {
  const { result } = await retryWithBackoff(async () => {
    try {
      if (!holder.client) {
        holder.client = await getPgClient(c, false)
        holder.ownsClient = true
      }
      await step(holder.client)
      return { ok: true as const, error: null as unknown }
    }
    catch (error) {
      if (isFreshPgClientRetryError(error)) {
        if (holder.client && holder.ownsClient)
          closeClient(c, holder.client)
        holder.client = undefined
        holder.ownsClient = false
      }
      return { ok: false as const, error }
    }
  }, {
    attempts: STAT_ORG_RETRY_ATTEMPTS,
    baseDelayMs: STAT_ORG_RETRY_DELAY_MS,
    shouldRetry: current => !current.ok && isFreshPgClientRetryError(current.error),
  })

  if (result && !result.ok)
    throw result.error
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const body = await parseBody<OrgToGet>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post cron_stat_org body', body })
  if (!body.orgId)
    throw simpleError('no_orgId', 'No orgId', { body })

  // `checkPlanStatusOnly()` may refresh the org metrics cache through
  // `get_plan_usage_and_fit_uncached()`, so this path must use a write-capable
  // primary client instead of a read-only pool, and retry on a fresh client if
  // Hyperdrive drops the idle connection during long-running plan calculations.
  const initialPgClient = await getPgClient(c, false)
  const holder: RetryablePgClientHolder = { client: initialPgClient, ownsClient: false }
  try {
    try {
      await runStepWithFreshPgClientRetry(c, holder, client =>
        checkPlanStatusOnly(c, body.orgId!, getDrizzleClient(client)))
    }
    catch (error) {
      cloudlog({ requestId: c.get('requestId'), message: 'checkPlanStatusOnly failed', orgId: body.orgId, error })
      throw error
    }

    // In a transaction: Hyperdrive can answer a bare SELECT of a writing function
    // from its query cache without running it.
    await runStepWithFreshPgClientRetry(c, holder, client =>
      withPgTransaction(client, tx => tx.query<ReyloRows['triggers_cron_stat_org']>(
        'SELECT public.mark_org_stats_refreshed($1, $2::timestamp without time zone)',
        [body.orgId, body.statsTargetAt ?? null],
      )).then(() => undefined))
    cloudlog({
      requestId: c.get('requestId'),
      message: 'org stats refresh marked complete',
      orgId: body.orgId,
      statsTargetAt: body.statsTargetAt,
    })

    return c.json(BRES)
  }
  finally {
    if (holder.client && holder.ownsClient)
      closeClient(c, holder.client)
    closeClient(c, initialPgClient)
  }
})
