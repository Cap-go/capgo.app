import { sql, type SQL } from './pg_sql.ts'

export type PlanAction = 'mau' | 'storage'

const PLAN_EXCEEDED_COLUMNS: Record<PlanAction, string> = {
  mau: 'mau_exceeded',
  storage: 'storage_exceeded',
}

export function buildPlanValidationExpression(
  actions: PlanAction[],
  ownerColumn: SQL,
) {
  const extraConditions = actions.map(action => ` AND ${PLAN_EXCEEDED_COLUMNS[action]} = false`).join('')
  const customerIdSubquery = sql<string | null>`(
    SELECT orgs.customer_id
    FROM public.orgs
    WHERE orgs.id = ${ownerColumn}
  )`
  // IMPORTANT: read replicas replicate table data but not views/functions.
  // Keep this expression replica-safe by relying on a replicated org flag.
  // has_usage_credits means the org currently has positive, unexpired credits.
  //
  // Backward compatibility for replicas that haven't replicated the column yet:
  // read via `to_jsonb(row)->>'has_usage_credits'` so the query still parses
  // even if the column doesn't exist. Missing column fails closed.
  //
  // Keep the subscription branch action-specific. is_good_plan also includes
  // build_time, which must not block update/upload paths when their own metrics fit.
  const hasCreditsExpression = sql`EXISTS (
    SELECT 1
    FROM public.orgs
    WHERE orgs.id = ${ownerColumn}
      AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
  )`
  return sql<boolean>`(${hasCreditsExpression}) OR EXISTS (
    SELECT 1
    FROM public.stripe_info
    WHERE stripe_info.customer_id = (
      ${customerIdSubquery}
    )
    AND (
      (stripe_info.trial_at::date > CURRENT_DATE)
      OR stripe_info.status = 'succeeded'
    )
    -- A trial is limited to its plan like a subscription: exceeded flags apply to both.
    ${sql.raw(extraConditions)}
  ) OR (${customerIdSubquery} IS NULL)`
}
