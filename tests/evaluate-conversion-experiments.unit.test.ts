import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import {
  buildOrgAppCreatedWithinWindowSql,
  buildOrgPaidWithinWindowSql,
  evaluateTwoProportionExperiment,
  normalTwoSidedPValue,
  PAID_OBSERVATION_WINDOW_DAYS,
  summarizeMaturedCohort,
} from '../scripts/evaluate-conversion-experiments'

describe('evaluate-conversion-experiments', () => {
  it('computes accurate two-sided normal p-values', () => {
    expect(normalTwoSidedPValue(0)).toBe(1)
    expect(normalTwoSidedPValue(1.96)).toBeCloseTo(0.05, 2)
    expect(normalTwoSidedPValue(2.576)).toBeCloseTo(0.01, 2)
  })

  it('excludes still-trialing users from matured cohort counts and avoids premature KILL decisions', () => {
    const now = new Date('2026-12-12T00:00:00.000Z')
    const fiveDaysAgo = '2026-12-07T00:00:00.000Z'
    const trialingArm = Array.from({ length: 300 }, () => ({
      signedUpAt: fiveDaysAgo,
      convertedAt: null,
    }))
    const controlSummary = summarizeMaturedCohort(trialingArm, PAID_OBSERVATION_WINDOW_DAYS, now)
    const treatmentSummary = summarizeMaturedCohort(trialingArm, PAID_OBSERVATION_WINDOW_DAYS, now)

    expect(controlSummary).toEqual({ maturedUsers: 0, maturedConversions: 0, immatureUsers: 300 })
    const res = evaluateTwoProportionExperiment({
      experiment: 'getting_started_milestone_lockin',
      category: 'paid',
      observationWindowDays: PAID_OBSERVATION_WINDOW_DAYS,
      immatureControlUsers: controlSummary.immatureUsers,
      immatureTreatmentUsers: treatmentSummary.immatureUsers,
      control: { users: controlSummary.maturedUsers, conversions: controlSummary.maturedConversions },
      treatment: { users: treatmentSummary.maturedUsers, conversions: treatmentSummary.maturedConversions },
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('CONTINUE_RUNNING')
    expect(res.reason).toContain('300 control, 300 treatment still in 16d observation window')
  })

  it('counts matured conversions strictly inside [signedUpAt, signedUpAt + observationWindowDays]', () => {
    const now = new Date('2026-12-27T00:00:00.000Z')
    const signedUpAt = '2026-12-07T00:00:00.000Z' // 20 days before now (>= 16d matured)
    const summary = summarizeMaturedCohort([
      { signedUpAt, convertedAt: '2026-12-22T12:00:00.000Z' }, // +15.5d -> inside 16d window
      { signedUpAt, convertedAt: '2026-12-26T00:00:00.000Z' }, // +19d -> outside 16d window
      { signedUpAt, convertedAt: null }, // matured non-converter
      { signedUpAt: '2026-12-20T00:00:00.000Z', convertedAt: '2026-12-21T00:00:00.000Z' }, // only 7d old -> immature
    ], PAID_OBSERVATION_WINDOW_DAYS, now)

    expect(summary).toEqual({ maturedUsers: 3, maturedConversions: 1, immatureUsers: 1 })
  })

  it('returns CONTINUE_RUNNING when sample size is below minSamplePerArm without severe harm', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'fast_first_app_onboarding',
      category: 'paid',
      control: { users: 80, conversions: 45 },
      treatment: { users: 82, conversions: 56 },
      minSamplePerArm: 200,
    })
    expect(res.decision).toBe('CONTINUE_RUNNING')
  })

  it('returns KEEP when minSamplePerArm is met with statistically significant positive lift', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'fast_first_app_onboarding',
      category: 'paid',
      control: { users: 220, conversions: 121 }, // 55.0%
      treatment: { users: 220, conversions: 165 }, // 75.0%
      minSamplePerArm: 200,
    })
    expect(res.decision).toBe('KEEP')
    expect(res.pValueTwoSided).toBeLessThan(0.01)
  })

  it('returns KILL early on severe statistically significant regression once >= 100 per arm', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'plans_annual_payg_clarity',
      category: 'paid',
      control: { users: 140, conversions: 35 }, // 25.0%
      treatment: { users: 140, conversions: 14 }, // 10.0%
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('KILL')
    expect(res.pValueTwoSided).toBeLessThan(0.02)
  })

  it('returns KILL when minSamplePerArm is reached without statistically significant lift', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'getting_started_milestone_lockin',
      category: 'paid',
      control: { users: 260, conversions: 26 },
      treatment: { users: 260, conversions: 28 },
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('KILL')
  })

  it('preserves historical app creation and payment checks across deleted/archived apps and credit top-ups', () => {
    const bounded = buildOrgAppCreatedWithinWindowSql('o', 'u.created_at', 'specs.window_days')
    expect(bounded).toContain('public.apps')
    expect(bounded).toContain('public.deleted_apps')
    expect(bounded).toContain('public.old_apps')
    expect(bounded).toContain('public.audit_logs')
    expect(bounded).toContain('al.table_name = \'apps\'')
    expect(bounded).toContain('al.operation = \'INSERT\'')
    expect(bounded).toContain('specs.window_days')

    const unbounded = buildOrgAppCreatedWithinWindowSql('o', 'expanded.created_at')
    expect(unbounded).toContain('public.deleted_apps')
    expect(unbounded).not.toContain('make_interval')

    const paidSql = buildOrgPaidWithinWindowSql('expanded.id', 'expanded.created_at', '16')
    expect(paidSql).toContain('public.stripe_info')
    expect(paidSql).toContain('public.usage_credit_grants')
  })

  it('executes generated app-creation and payment SQL predicates against timestamped records', async () => {
    const db = new PGlite()
    try {
      await db.exec(`
        CREATE TABLE public.orgs (id uuid PRIMARY KEY, created_by uuid NOT NULL, customer_id text);
        CREATE TABLE public.apps (app_id text PRIMARY KEY, owner_org uuid NOT NULL, created_at timestamptz);
        CREATE TABLE public.deleted_apps (app_id text PRIMARY KEY, owner_org uuid NOT NULL, created_at timestamptz);
        CREATE TABLE public.old_apps (id serial PRIMARY KEY, owner_org uuid NOT NULL, app_created_at timestamptz);
        CREATE TABLE public.audit_logs (id serial PRIMARY KEY, org_id uuid NOT NULL, table_name text NOT NULL, operation text NOT NULL, created_at timestamptz);
        CREATE TABLE public.stripe_info (customer_id text PRIMARY KEY, paid_at timestamptz);
        CREATE TABLE public.usage_credit_grants (id serial PRIMARY KEY, org_id uuid NOT NULL, source text NOT NULL, credits_total integer NOT NULL, granted_at timestamptz);
      `)

      const signupAt = '2026-12-07T00:00:00Z'
      const boundedAppSql = `
        WITH u AS (SELECT $1::uuid AS id, $2::timestamptz AS created_at)
        SELECT EXISTS (
          SELECT 1 FROM public.orgs o
          WHERE o.created_by = u.id
            AND ${buildOrgAppCreatedWithinWindowSql('o', 'u.created_at', '1')}
        ) AS matched
        FROM u
      `
      const unboundedAppSql = `
        WITH u AS (SELECT $1::uuid AS id, $2::timestamptz AS created_at)
        SELECT EXISTS (
          SELECT 1 FROM public.orgs o
          WHERE o.created_by = u.id
            AND ${buildOrgAppCreatedWithinWindowSql('o', 'u.created_at')}
        ) AS matched
        FROM u
      `
      const paidSql = `
        WITH u AS (SELECT $1::uuid AS id, $2::timestamptz AS created_at)
        SELECT ${buildOrgPaidWithinWindowSql('u.id', 'u.created_at', '16')} AS matched
        FROM u
      `

      const checkOrg = async (userId: string, orgId: string, customerId: string | null = null) => {
        await db.query('INSERT INTO public.orgs (id, created_by, customer_id) VALUES ($1::uuid, $2::uuid, $3)', [orgId, userId, customerId])
        const boundedRes = await db.query<{ matched: boolean }>(boundedAppSql, [userId, signupAt])
        const unboundedRes = await db.query<{ matched: boolean }>(unboundedAppSql, [userId, signupAt])
        const paidRes = await db.query<{ matched: boolean }>(paidSql, [userId, signupAt])
        return {
          boundedApp: boundedRes.rows[0].matched,
          unboundedApp: unboundedRes.rows[0].matched,
          paid: paidRes.rows[0].matched,
        }
      }

      // 1. Live app inside 1d window -> bounded true, unbounded true
      const u1 = '00000000-0000-4000-8000-000000000001'
      const o1 = '10000000-0000-4000-8000-000000000001'
      await db.query('INSERT INTO public.apps VALUES ($1, $2::uuid, $3)', ['com.test.inwindow', o1, '2026-12-07T12:00:00Z'])
      expect(await checkOrg(u1, o1)).toEqual({ boundedApp: true, unboundedApp: true, paid: false })

      // 2. Pre-signup transferred live app and NULL created_at row -> bounded false
      const u2 = '00000000-0000-4000-8000-000000000002'
      const o2 = '10000000-0000-4000-8000-000000000002'
      await db.query('INSERT INTO public.apps VALUES ($1, $2::uuid, $3), ($4, $2::uuid, NULL)', ['com.test.presignup', o2, '2026-12-06T23:00:00Z', 'com.test.nullts'])
      expect(await checkOrg(u2, o2)).toEqual({ boundedApp: false, unboundedApp: true, paid: false })

      // 3. Live app after 1d window -> bounded false, unbounded true
      const u3 = '00000000-0000-4000-8000-000000000003'
      const o3 = '10000000-0000-4000-8000-000000000003'
      await db.query('INSERT INTO public.apps VALUES ($1, $2::uuid, $3)', ['com.test.lateapp', o3, '2026-12-09T00:00:00Z'])
      expect(await checkOrg(u3, o3)).toEqual({ boundedApp: false, unboundedApp: true, paid: false })

      // 4. Deleted app inside vs outside 1d window -> respects timestamp bounds
      const u4In = '00000000-0000-4000-8000-000000000004'
      const o4In = '10000000-0000-4000-8000-000000000004'
      await db.query('INSERT INTO public.deleted_apps VALUES ($1, $2::uuid, $3)', ['com.test.delin', o4In, '2026-12-07T06:00:00Z'])
      expect(await checkOrg(u4In, o4In)).toEqual({ boundedApp: true, unboundedApp: true, paid: false })

      const u4Out = '00000000-0000-4000-8000-000000000005'
      const o4Out = '10000000-0000-4000-8000-000000000005'
      await db.query('INSERT INTO public.deleted_apps VALUES ($1, $2::uuid, $3)', ['com.test.delout', o4Out, '2026-12-09T06:00:00Z'])
      expect(await checkOrg(u4Out, o4Out)).toEqual({ boundedApp: false, unboundedApp: true, paid: false })

      // 5. Archived old_apps inside vs outside 1d window
      const u5In = '00000000-0000-4000-8000-000000000006'
      const o5In = '10000000-0000-4000-8000-000000000006'
      await db.query('INSERT INTO public.old_apps (owner_org, app_created_at) VALUES ($1::uuid, $2)', [o5In, '2026-12-07T08:00:00Z'])
      expect(await checkOrg(u5In, o5In)).toEqual({ boundedApp: true, unboundedApp: true, paid: false })

      const u5Out = '00000000-0000-4000-8000-000000000007'
      const o5Out = '10000000-0000-4000-8000-000000000007'
      await db.query('INSERT INTO public.old_apps (owner_org, app_created_at) VALUES ($1::uuid, $2)', [o5Out, '2026-12-09T08:00:00Z'])
      expect(await checkOrg(u5Out, o5Out)).toEqual({ boundedApp: false, unboundedApp: true, paid: false })

      // 6. audit_logs INSERT inside window vs DELETE / outside window
      const u6In = '00000000-0000-4000-8000-000000000008'
      const o6In = '10000000-0000-4000-8000-000000000008'
      await db.query("INSERT INTO public.audit_logs (org_id, table_name, operation, created_at) VALUES ($1::uuid, 'apps', 'INSERT', $2)", [o6In, '2026-12-07T10:00:00Z'])
      expect(await checkOrg(u6In, o6In)).toEqual({ boundedApp: true, unboundedApp: true, paid: false })

      const u6BadOp = '00000000-0000-4000-8000-000000000009'
      const o6BadOp = '10000000-0000-4000-8000-000000000009'
      await db.query("INSERT INTO public.audit_logs (org_id, table_name, operation, created_at) VALUES ($1::uuid, 'apps', 'DELETE', $2)", [o6BadOp, '2026-12-07T10:00:00Z'])
      expect(await checkOrg(u6BadOp, o6BadOp)).toEqual({ boundedApp: false, unboundedApp: false, paid: false })

      const u6Out = '00000000-0000-4000-8000-000000000010'
      const o6Out = '10000000-0000-4000-8000-000000000010'
      await db.query("INSERT INTO public.audit_logs (org_id, table_name, operation, created_at) VALUES ($1::uuid, 'apps', 'INSERT', $2)", [o6Out, '2026-12-09T10:00:00Z'])
      expect(await checkOrg(u6Out, o6Out)).toEqual({ boundedApp: false, unboundedApp: true, paid: false })

      // 7. stripe_info paid_at inside vs pre-signup vs outside 16d window
      const u7In = '00000000-0000-4000-8000-000000000011'
      const o7In = '10000000-0000-4000-8000-000000000011'
      await db.query('INSERT INTO public.stripe_info VALUES ($1, $2)', ['cus_in', '2026-12-20T00:00:00Z'])
      expect(await checkOrg(u7In, o7In, 'cus_in')).toEqual({ boundedApp: false, unboundedApp: false, paid: true })

      const u7Pre = '00000000-0000-4000-8000-000000000012'
      const o7Pre = '10000000-0000-4000-8000-000000000012'
      await db.query('INSERT INTO public.stripe_info VALUES ($1, $2)', ['cus_pre', '2026-12-06T12:00:00Z'])
      expect(await checkOrg(u7Pre, o7Pre, 'cus_pre')).toEqual({ boundedApp: false, unboundedApp: false, paid: false })

      const u7Out = '00000000-0000-4000-8000-000000000013'
      const o7Out = '10000000-0000-4000-8000-000000000013'
      await db.query('INSERT INTO public.stripe_info VALUES ($1, $2)', ['cus_out', '2026-12-25T00:00:00Z'])
      expect(await checkOrg(u7Out, o7Out, 'cus_out')).toEqual({ boundedApp: false, unboundedApp: false, paid: false })

      // 8. usage_credit_grants: positive stripe_top_up in window vs 0 credits, wrong source, outside window
      const u8In = '00000000-0000-4000-8000-000000000014'
      const o8In = '10000000-0000-4000-8000-000000000014'
      await db.query("INSERT INTO public.usage_credit_grants (org_id, source, credits_total, granted_at) VALUES ($1::uuid, 'stripe_top_up', 500, $2)", [o8In, '2026-12-10T00:00:00Z'])
      expect(await checkOrg(u8In, o8In)).toEqual({ boundedApp: false, unboundedApp: false, paid: true })

      const u8Zero = '00000000-0000-4000-8000-000000000015'
      const o8Zero = '10000000-0000-4000-8000-000000000015'
      await db.query("INSERT INTO public.usage_credit_grants (org_id, source, credits_total, granted_at) VALUES ($1::uuid, 'stripe_top_up', 0, $2)", [o8Zero, '2026-12-10T00:00:00Z'])
      expect(await checkOrg(u8Zero, o8Zero)).toEqual({ boundedApp: false, unboundedApp: false, paid: false })

      const u8Manual = '00000000-0000-4000-8000-000000000016'
      const o8Manual = '10000000-0000-4000-8000-000000000016'
      await db.query("INSERT INTO public.usage_credit_grants (org_id, source, credits_total, granted_at) VALUES ($1::uuid, 'manual', 500, $2)", [o8Manual, '2026-12-10T00:00:00Z'])
      expect(await checkOrg(u8Manual, o8Manual)).toEqual({ boundedApp: false, unboundedApp: false, paid: false })

      const u8Out = '00000000-0000-4000-8000-000000000017'
      const o8Out = '10000000-0000-4000-8000-000000000017'
      await db.query("INSERT INTO public.usage_credit_grants (org_id, source, credits_total, granted_at) VALUES ($1::uuid, 'stripe_top_up', 500, $2)", [o8Out, '2026-12-26T00:00:00Z'])
      expect(await checkOrg(u8Out, o8Out)).toEqual({ boundedApp: false, unboundedApp: false, paid: false })
    }
    finally {
      await db.close()
    }
  }, 30000)
})
