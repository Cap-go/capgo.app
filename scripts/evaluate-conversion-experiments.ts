import { readFileSync } from 'node:fs'
import process from 'node:process'
import { parse } from 'dotenv'
import pg from 'pg'

export type ExperimentDecision = 'KEEP' | 'KILL' | 'CONTINUE_RUNNING'

export interface VariantCounts {
  users: number
  conversions: number
  guardrailConversions?: number
}

export interface ExperimentEvaluation {
  experiment: string
  category: 'register' | 'paid'
  control: VariantCounts & { ratePct: number }
  treatment: VariantCounts & { ratePct: number }
  relativeLiftPct: number | null
  pValueTwoSided: number
  minSamplePerArm: number
  decision: ExperimentDecision
  reason: string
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
}): ExperimentEvaluation {
  const { experiment, category, control, treatment, minSamplePerArm, alpha = 0.05 } = input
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
  let reason = `Collecting sample (${control.users}/${minSamplePerArm} control, ${treatment.users}/${minSamplePerArm} treatment).`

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
    control: { ...control, ratePct: rateC },
    treatment: { ...treatment, ratePct: rateT },
    relativeLiftPct,
    pValueTwoSided,
    minSamplePerArm,
    decision,
    reason,
  }
}

async function runLiveEvaluation() {
  const envFile = process.env.CAPGO_PROD_ENV_FILE || '/Users/martindonadieu/Projects/capgo_all/capgo/internal/cloudflare/.env.prod'
  const env = process.env.MAIN_SUPABASE_DB_URL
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

    // Evaluate Paid Conversion Experiments (P1, P2, P3) from public.users.onboarding->'abtests'
    const paidRows = await client.query<{
      test_name: string
      branch: string
      users: number
      app_created: number
      ota_or_bundle: number
      paid_sub: number
    }>(`
      SELECT
        kv.key AS test_name,
        kv.value->>'branch' AS branch,
        count(*)::int AS users,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.orgs o JOIN public.apps ap ON ap.owner_org = o.id WHERE o.created_by = u.id))::int AS app_created,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM public.orgs o JOIN public.apps ap ON ap.owner_org = o.id
          WHERE o.created_by = u.id AND (
            (ap.onboarding #>> '{features,ota,succeeded_at}') IS NOT NULL
            OR EXISTS (SELECT 1 FROM public.app_versions av WHERE av.app_id = ap.app_id LIMIT 1)
          )
        ))::int AS ota_or_bundle,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM public.orgs o JOIN public.stripe_info si ON si.customer_id = o.customer_id
          WHERE o.created_by = u.id AND si.paid_at >= u.created_at
        ) OR EXISTS (
          SELECT 1 FROM public.orgs o JOIN public.usage_credit_grants g ON g.org_id = o.id
          WHERE o.created_by = u.id AND g.source = 'stripe_top_up' AND g.credits_total > 0 AND g.granted_at >= u.created_at
        ))::int AS paid_sub
      FROM public.users u
      CROSS JOIN LATERAL jsonb_each(
        CASE WHEN jsonb_typeof(u.onboarding->'abtests') = 'object' THEN u.onboarding->'abtests' ELSE '{}'::jsonb END
      ) AS kv(key, value)
      WHERE NOT u.created_via_invite
        AND u.created_at >= '2026-12-07T00:00:00Z'::timestamptz
        AND kv.key IN ('fast_first_app_onboarding', 'getting_started_milestone_lockin', 'plans_annual_payg_clarity')
      GROUP BY 1, 2
      ORDER BY 1, 2
    `)

    // Evaluate Registration Experiments downstream quality in DB (utm_term = exp:r1=...,r2=...,r3=...)
    const regDownstream = await client.query<{
      code: string
      variant: string
      signups: number
      app_created: number
      paid_any: number
    }>(`
      WITH tagged AS (
        SELECT a.id, a.created_at, a.raw_user_meta_data->>'utm_term' AS term
        FROM auth.users a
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
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.orgs o JOIN public.apps ap ON ap.owner_org = o.id WHERE o.created_by = expanded.id))::int AS app_created,
             count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.orgs o JOIN public.stripe_info si ON si.customer_id = o.customer_id WHERE o.created_by = expanded.id AND si.paid_at >= expanded.created_at))::int AS paid_any
      FROM expanded
      WHERE code IN ('r1', 'r2', 'r3') AND variant IN ('T', 'C')
      GROUP BY 1, 2
      ORDER BY 1, 2
    `)

    await client.query('ROLLBACK')

    const evaluations: ExperimentEvaluation[] = []
    for (const [name, minArm, metricCol] of [
      ['fast_first_app_onboarding', 200, 'app_created'],
      ['getting_started_milestone_lockin', 250, 'paid_sub'],
      ['plans_annual_payg_clarity', 250, 'paid_sub'],
    ] as const) {
      const rowA = paidRows.rows.find(r => r.test_name === name && r.branch === 'A')
      const rowB = paidRows.rows.find(r => r.test_name === name && r.branch === 'B')
      evaluations.push(evaluateTwoProportionExperiment({
        experiment: name,
        category: 'paid',
        control: { users: rowB?.users ?? 0, conversions: rowB ? rowB[metricCol] : 0 },
        treatment: { users: rowA?.users ?? 0, conversions: rowA ? rowA[metricCol] : 0 },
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
