import type { Context } from 'hono'
import type { PgClient } from './pg.ts'
import type { CancelFeedback } from './stripe_in_app.ts'
import {
  insertCancelAttempt,
  recordCancelAttemptCanceled as recordCancelAttemptCanceledQuery,
  recordFounderCallClick as recordFounderCallClickQuery,
} from './billing_queries.generated.ts'
import { cloudlogErr } from './logging.ts'
import { closeClient, getPgClient } from './pg.ts'

// Records each cancel attempt that reaches the offer step in public.cancel_attempts,
// so the admin dashboard can measure every outcome: the discount or credits offer,
// the call with the founder, or no offer at all. Recording never blocks the cancel
// flow: a failure is logged and the customer goes on.

// Reasons a conversation can solve better than a price: the cancel flow offers a
// call with the founder before canceling.
export const FOUNDER_CALL_REASONS: readonly CancelFeedback[] = ['missing_features', 'switched_service', 'too_complex', 'low_quality', 'customer_service']

export function showsFounderCall(reason: CancelFeedback) {
  return FOUNDER_CALL_REASONS.includes(reason)
}

async function run<T>(c: Context, message: string, exec: (pg: PgClient) => Promise<T>, fallback: T): Promise<T> {
  try {
    const pg = await getPgClient(c)
    try {
      return await exec(pg)
    }
    finally {
      await closeClient(c, pg)
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message, error })
    return fallback
  }
}

/** The new attempt id, or null when it could not be recorded. */
export async function recordCancelAttempt(c: Context, attempt: { orgId: string, customerId: string, reason: CancelFeedback, offerId: string | null, founderCall: boolean }) {
  return await run<string | null>(
    c,
    'cancel attempt record failed',
    async (pg) => {
      const row = await insertCancelAttempt.run(pg, {
        orgId: attempt.orgId,
        customerId: attempt.customerId,
        reason: attempt.reason,
        offerId: attempt.offerId ?? null,
        founderCallShown: attempt.founderCall,
      })
      return row?.id ?? null
    },
    null,
  )
}

// Both updates are scoped to the caller's org, so an attempt id alone changes nothing elsewhere.
export async function recordFounderCallClick(c: Context, orgId: string, attemptId: string) {
  await run(
    c,
    'cancel attempt founder click failed',
    pg => recordFounderCallClickQuery.run(pg, { attemptId, orgId }),
    undefined,
  )
}

export async function recordCancelAttemptCanceled(c: Context, orgId: string, attemptId: string) {
  await run(
    c,
    'cancel attempt canceled failed',
    pg => recordCancelAttemptCanceledQuery.run(pg, { attemptId, orgId }),
    undefined,
  )
}
