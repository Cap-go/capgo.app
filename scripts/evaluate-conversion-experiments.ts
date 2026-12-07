import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parse } from 'dotenv'
import pg from 'pg'

export const ACTIVATION_OBSERVATION_WINDOW_DAYS = 1
export const PAID_OBSERVATION_WINDOW_DAYS = 16
const MS_PER_DAY = 86_400_000

export type ExperimentDecision = 'KEEP' | 'KILL' | 'CONTINUE_RUNNING'

export interface VariantCounts {
  users: number
  conversions: number
  guardrailConversions?: number
}

export interface CohortUserOutcome {
  signedUpAt: string | Date
  convertedAt?: string | Date | null
}

export interface ExperimentEvaluation {
  experiment: string
  category: 'register' | 'paid'
  observationWindowDays?: number
  immatureControlUsers?: number
  immatureTreatmentUsers?: number
  control: VariantCounts & { ratePct: number }
  treatment: VariantCounts & { ratePct: number }
  relativeLiftPct: number | null
  pValueTwoSided: number
  minSamplePerArm: number
  decision: ExperimentDecision
  reason: string
}

export function summarizeMaturedCohort(
  records: readonly CohortUserOutcome[],
  observationWindowDays: number,
  now: string | Date = new Date(),
): { maturedUsers: number, maturedConversions: number, immatureUsers: number } {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now)
  const windowMs = Math.max(0, observationWindowDays) * MS_PER_DAY
  const cutoffMs = nowMs - windowMs
  let maturedUsers = 0
  let maturedConversions = 0
  let immatureUsers = 0

  for (const record of records) {
    const signedUpMs = record.signedUpAt instanceof Date ? record.signedUpAt.getTime() : Date.parse(record.signedUpAt)
    if (!Number.isFinite(signedUpMs))
      continue
    if (signedUpMs > cutoffMs) {
      immatureUsers++
      continue
    }
    maturedUsers++
    if (record.convertedAt) {
      const convertedMs = record.convertedAt instanceof Date ? record.convertedAt.getTime() : Date.parse(record.convertedAt)
      if (Number.isFinite(convertedMs) && convertedMs >= signedUpMs && convertedMs <= signedUpMs + windowMs)
        maturedConversions++
    }
  }

  return { maturedUsers, maturedConversions, immatureUsers }
}

// Standard normal survival function approximation (Abramowitz & Stegun 7.1.26)
export function normalTwoSidedPValue(zAbs: number): number {
  if (!Number.isFinite(zAbs) || zAbs <= 0)
    return 1
  const t = 1 / (1 + 0.2316419 * zAbs)
  const d = 0.3989422804014327 * Math.exp((-zAbs * zAbs) / 2)
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return Math.min(1, Math.max(0, 2 * d * poly))
}

export function evaluateTwoProportionExperiment(input: {
  experiment: string
  category: 'register' | 'paid'
  control: VariantCounts
  treatment: VariantCounts
  minSamplePerArm: number
  alpha?: number
  observationWindowDays?: number
  immatureControlUsers?: number
  immatureTreatmentUsers?: number
}): ExperimentEvaluation {
  const {
    experiment,
    category,
    control,
    treatment,
    minSamplePerArm,
    alpha = 0.05,
    observationWindowDays,
    immatureControlUsers,
    immatureTreatmentUsers,
  } = input
  const pC = control.users > 0 ? control.conversions / control.users : 0
  const pT = treatment.users > 0 ? treatment.conversions / treatment.users : 0
  const rateC = Math.round(pC * 10000) / 100
  const rateT = Math.round(pT * 10000) / 100
  const relativeLiftPct = pC > 0 ? Math.round(((pT - pC) / pC) * 10000) / 100 : null

  const totalUsers = control.users + treatment.users
  const pooled = totalUsers > 0 ? (control.conversions + treatment.conversions) / totalUsers : 0
  const se = control.users > 0 && treatment.users > 0
    ? Math.sqrt(pooled * (1 - pooled) * (1 / control.users + 1 / treatment.users))
    : 0
  const z = se > 0 ? (pT - pC) / se : 0
  const pValueTwoSided = Math.round(normalTwoSidedPValue(Math.abs(z)) * 10000) / 10000

  let decision: ExperimentDecision = 'CONTINUE_RUNNING'
  let reason = observationWindowDays !== undefined
    ? `Collecting matured ${observationWindowDays}d sample (${control.users}/${minSamplePerArm} control, ${treatment.users}/${minSamplePerArm} treatment; ${immatureControlUsers ?? 0} control, ${immatureTreatmentUsers ?? 0} treatment still in ${observationWindowDays}d observation window).`
    : `Collecting sample (${control.users}/${minSamplePerArm} control, ${treatment.users}/${minSamplePerArm} treatment).`

  // Early severe regression circuit-breaker (>= 100 per arm and statistically significant negative lift at p < 0.02)
  if (control.users >= 100 && treatment.users >= 100 && pT < pC && pValueTwoSided < 0.02) {
    decision = 'KILL'
    reason = `Early harm stop: treatment underperforms control (${rateT}% vs ${rateC}%, p=${pValueTwoSided}).`
  }
  else if (control.users >= minSamplePerArm && treatment.users >= minSamplePerArm) {
    if (pT > pC && pValueTwoSided < alpha) {
      decision = 'KEEP'
      reason = `Statistically significant lift (+${relativeLiftPct}% relative, ${rateT}% vs ${rateC}%, p=${pValueTwoSided}). Promote treatment to 100%.`
    }
    else if (pT <= pC) {
      decision = 'KILL'
      reason = `Target sample reached with non-positive lift (${rateT}% vs ${rateC}%, p=${pValueTwoSided}). Revert to control.`
    }
    else {
      decision = 'KILL'
      reason = `Target sample reached without statistical significance (+${relativeLiftPct}% relative, p=${pValueTwoSided} >= ${alpha}). Kill or extend if underpowered.`
    }
  }

  return {
    experiment,
    category,
    ...(observationWindowDays !== undefined ? { observationWindowDays } : {}),
    ...(immatureControlUsers !== undefined ? { immatureControlUsers } : {}),
    ...(immatureTreatmentUsers !== undefined ? { immatureTreatmentUsers } : {}),
    control: { ...control, ratePct: rateC },
    treatment: { ...treatment, ratePct: rateT },
    relativeLiftPct,
    pValueTwoSided,
    minSamplePerArm,
    decision,
    reason,
  }
}

export function buildOrgAppCreatedWithinWindowSql(
  orgAlias: string,
  userCreatedExpr: string,
  windowDaysExpr?: string,
): string {
  const windowUpper = windowDaysExpr
    ? ` + make_interval(days => ${windowDaysExpr})`
    : null
  const upperBound = (col: string, allowNull = false) => {
    if (!windowUpper)
      return ''
    return allowNull
      ? ` AND (${col} IS NULL OR ${col} <= ${userCreatedExpr}${windowUpper})`
      : ` AND ${col} >= ${userCreatedExpr} AND ${col} <= ${userCreatedExpr}${windowUpper}`
  }
  return `(
    EXISTS (
      SELECT 1 FROM public.apps ap
      WHERE ap.owner_org = ${orgAlias}.id${upperBound('ap.created_at', true)}
    )
    OR EXISTS (
      SELECT 1 FROM public.deleted_apps da
      WHERE da.owner_org = ${orgAlias}.id${upperBound('da.created_at')}
    )
    OR EXISTS (
      SELECT 1 FROM public.old_apps oa
      WHERE oa.owner_org = ${orgAlias}.id${upperBound('oa.app_created_at')}
    )
    OR EXISTS (
      SELECT 1 FROM public.audit_logs al
      WHERE al.org_id = ${orgAlias}.id${upperBound('al.created_at')}
        AND al.table_name = 'apps'
        AND al.operation = 'INSERT'
    )
  )`
}

export function buildOrgPaidWithinWindowSql(
  ownerExpr: string,
  userCreatedExpr: string,
  windowDaysExpr: string,
): string {
  const upper = `${userCreatedExpr} + make_interval(days => ${windowDaysExpr})`
  return `(
    EXISTS (
      SELECT 1 FROM public.orgs o
      JOIN public.stripe_info si ON si.customer_id = o.customer_id
      WHERE o.created_by = ${ownerExpr}
        AND si.paid_at >= ${userCreatedExpr}
        AND si.paid_at <= ${upper}
    )
    OR EXISTS (
      SELECT 1 FROM public.orgs o
      JOIN public.usage_credit_grants g ON g.org_id = o.id
      WHERE o.created_by = ${ownerExpr}
        AND g.source = 'stripe_top_up'
        AND g.credits_total > 0
        AND g.granted_at >= ${userCreatedExpr}
        AND g.granted_at <= ${upper}
    )
  )`
}

async function runLiveEvaluation() {
  const envFile = process.env.CAPGO_PROD_ENV_FILE || '/Users/martindonadieu/Projects/capgo_all/capgo/internal/cloudflare/.env.prod'
  const env = (process.env.MAIN_SUPABASE_DB_URL || process.env.SUPABASE_DB_URL)
    ? process.env
    : parse(readFileSync(envFile, 'utf8'))
  const rawDbUrl = env.MAIN_SUPABASE_DB_URL || env.SUPABASE_DB_URL || ''
  if (!rawDbUrl)
    throw new Error('MAIN_SUPABASE_DB_URL or SUPABASE_DB_URL is required')

  const dbUrlObj = new URL(rawDbUrl)
  dbUrlObj.searchParams.set('uselibpqcompat', 'true')
  if (!dbUrlObj.searchParams.has('sslmode'))
    dbUrlObj.searchParams.set('sslmode', 'require')

  const pool = new pg.Pool({ connectionString: dbUrlObj.toString(), max: 2, ssl: { rejectUnauthorized: false } })
  const client = await pool.connect()
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await client.query('SET LOCAL statement_timeout = \'25s\'')

    // Evaluate Paid Conversion Experiments (P1, P2, P3) only over users who completed each experiment's observation window
    const paidRows = await client.query<{
      test_name: string
      branch: string
      window_days: number
      matured_users: number
      immature_users: number
      matured_app_created: number
      matured_paid_sub: number
    }>(`
      SELECT
        kv.key AS test_name,
        kv.value->>'branch' AS branch,
        specs.window_days,
        count(*) FILTER (WHERE u.created_at <= now() - make_interval(days => specs.window_days))::int AS matured_users,
        count(*) FILTER (WHERE u.created_at > now() - make_interval(days => specs.window_days))::int AS immature_users,
        count(*) FILTER (
          WHERE u.created_at <= now() - make_interval(days => specs.window_days)
            AND EXISTS (
              SELECT 1 FROM public.orgs o
              WHERE o.created_by = u.id
                AND ${buildOrgAppCreatedWithinWindowSql('o', 'u.created_at', 'specs.window_days')}
            )
        )::int AS matured_app_created,
        count(*) FILTER (
          WHERE u.created_at <= now() - make_interval(days => specs.window_days)
            AND ${buildOrgPaidWithinWindowSql('u.id', 'u.created_at', 'specs.window_days')}
        )::int AS matured_paid_sub
      FROM public.users u
      CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(u.onboarding->'abtests') = 'object' THEN u.onboarding->'abtests' ELSE '{}'::jsonb END
      ) AS kv(key, value)
      JOIN (
        VALUES
          ('fast_first_app_onboarding', ${ACTIVATION_OBSERVATION_WINDOW_DAYS}),
          ('getting_started_milestone_lockin', ${PAID_OBSERVATION_WINDOW_DAYS}),
          ('plans_annual_payg_clarity', ${PAID_OBSERVATION_WINDOW_DAYS})
      ) AS specs(test_name, window_days) ON specs.test_name = kv.key
      WHERE NOT u.created_via_invite
        AND u.created_at >= '2026-12-07T00:00:00Z'::timestamptz
      GROUP BY 1, 2, 3
      ORDER BY 1, 2
    `)

    // Evaluate Registration Experiments downstream quality in DB (utm_term = exp:r1=...,r2=...,r3=...)
    const regDownstream = await client.query<{
      code: string
      variant: string
      signups: number
      matured_16d_signups: number
      app_created: number
      matured_16d_paid: number
    }>(`
      WITH tagged AS (
        SELECT a.id, a.created_at, a.raw_user_meta_data->>'utm_term' AS term
        FROM auth_cf.users a
        JOIN public.users u ON u.id = a.id
        WHERE NOT u.created_via_invite
          AND a.created_at >= '2026-12-07T00:00:00Z'::timestamptz
          AND (a.raw_user_meta_data->>'utm_term') LIKE 'exp:%'
      ),
      expanded AS (
        SELECT id, created_at,
               split_part(pair, '=', 1) AS code,
               split_part(pair, '=', 2) AS variant
        FROM tagged,
             LATERAL unnest(string_to_array(substring(term FROM 5), ',')) AS pair
      )
      SELECT code, variant,
             count(*)::int AS signups,
             count(*) FILTER (WHERE expanded.created_at <= now() - make_interval(days => ${PAID_OBSERVATION_WINDOW_DAYS}))::int AS matured_16d_signups,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.orgs o WHERE o.created_by = expanded.id AND ${buildOrgAppCreatedWithinWindowSql('o', 'expanded.created_at')}))::int AS app_created,
             count(*) FILTER (
               WHERE expanded.created_at <= now() - make_interval(days => ${PAID_OBSERVATION_WINDOW_DAYS})
                 AND ${buildOrgPaidWithinWindowSql('expanded.id', 'expanded.created_at', String(PAID_OBSERVATION_WINDOW_DAYS))}
             )::int AS matured_16d_paid
      FROM expanded
      WHERE code IN ('r1', 'r2', 'r3') AND variant IN ('T', 'C')
      GROUP BY 1, 2
      ORDER BY 1, 2
    `)

    await client.query('ROLLBACK')

    const evaluations: ExperimentEvaluation[] = []
    for (const [name, minArm, windowDays, metricCol] of [
      ['fast_first_app_onboarding', 200, ACTIVATION_OBSERVATION_WINDOW_DAYS, 'matured_app_created'],
      ['getting_started_milestone_lockin', 250, PAID_OBSERVATION_WINDOW_DAYS, 'matured_paid_sub'],
      ['plans_annual_payg_clarity', 250, PAID_OBSERVATION_WINDOW_DAYS, 'matured_paid_sub'],
    ] as const) {
      const rowA = paidRows.rows.find(r => r.test_name === name && r.branch === 'A')
      const rowB = paidRows.rows.find(r => r.test_name === name && r.branch === 'B')
      evaluations.push(evaluateTwoProportionExperiment({
        experiment: name,
        category: 'paid',
        observationWindowDays: windowDays,
        immatureControlUsers: rowB?.immature_users ?? 0,
        immatureTreatmentUsers: rowA?.immature_users ?? 0,
        control: { users: rowB?.matured_users ?? 0, conversions: rowB ? rowB[metricCol] : 0 },
        treatment: { users: rowA?.matured_users ?? 0, conversions: rowA ? rowA[metricCol] : 0 },
        minSamplePerArm: minArm,
      }))
    }

    console.log(JSON.stringify({
      evaluatedAt: new Date().toISOString(),
      paidExperiments: evaluations,
      registrationSignupsByVariant: regDownstream.rows,
    }, null, 2))
  }
  finally {
    client.release()
    await pool.end()
  }
}

if (import.meta.main) {
  runLiveEvaluation().catch((err) => {
    console.error('Evaluation failed:', err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
