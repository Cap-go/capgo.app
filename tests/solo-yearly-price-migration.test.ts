import { runSqlScript } from '../scripts/run-sql-script.ts'
import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
/**
 * Replays 20261201120000_solo_yearly_two_months_free.sql on a production-shaped Solo row.
 * The migration only matches the live 2026-10 yearly price, so a plain database reset never runs it.
 */
import type { PriceTier } from '../supabase/functions/_backend/utils/country_price_tier.ts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { stripeEventTestUtils } from '../supabase/functions/_backend/triggers/stripe_event.ts'
import { getPlanPriceId, getRegionalPlanPriceId } from '../supabase/functions/_backend/utils/stripe_billing.ts'
import { POSTGRES_URL, USER_ID } from './test-utils'

const MIGRATION_SQL = readFileSync(
  new URL('../supabase/migrations/20261201120000_solo_yearly_two_months_free.sql', import.meta.url),
  'utf8',
)

const PROD_SOLO_PRODUCT = 'prod_LQIzwwVu6oMmAz'

type TierIds = Record<'price_m_id' | 'price_y_id' | 'price_m_id_us' | 'price_y_id_us', string>
type RegionalTier = Exclude<PriceTier, 'p100'>

// Live Solo prices before the migration (2026-10).
const OLD = {
  price_m_id: 'price_1UUwaeGH46eYKnWwikQlk8Y8',
  price_y_id: 'price_1UUwapGH46eYKnWwXVBNFJsM',
  price_m_id_us: 'price_1UUwcBLr632EP5z4vsqW3Tm3',
  price_y_id_us: 'price_1UUwcMLr632EP5z4pOicTG4d',
}
const OLD_REGIONAL: Record<RegionalTier, TierIds> = {
  p85: { price_m_id: 'price_1UUwanGH46eYKnWwKvCMscEf', price_y_id: 'price_1UUwazGH46eYKnWwIMXUE2bK', price_m_id_us: 'price_1UUwcKLr632EP5z4Qpny9Utl', price_y_id_us: 'price_1UUwcVLr632EP5z4b3iWS6mZ' },
  p70: { price_m_id: 'price_1UUwamGH46eYKnWwHrWIu0pc', price_y_id: 'price_1UUwaxGH46eYKnWwwmPm9ucX', price_m_id_us: 'price_1UUwcILr632EP5z4kKSTSjP0', price_y_id_us: 'price_1UUwcTLr632EP5z4zLghNyFO' },
  p60: { price_m_id: 'price_1UUwakGH46eYKnWwTqUAhU4F', price_y_id: 'price_1UUwavGH46eYKnWwyAoi81OT', price_m_id_us: 'price_1UUwcGLr632EP5z43hGImJHf', price_y_id_us: 'price_1UUwcRLr632EP5z4hz1v6pNj' },
  p50: { price_m_id: 'price_1UUwaiGH46eYKnWwRN2sZwtA', price_y_id: 'price_1UUwatGH46eYKnWwDfEM6YiL', price_m_id_us: 'price_1UUwcELr632EP5z413Gk4SQ8', price_y_id_us: 'price_1UUwcPLr632EP5z44C8bYwvE' },
}
// New yearly prices: 10x the monthly price of each tier.
const NEW_YEARLY = { ee: 'price_1UhhnhGH46eYKnWwJwdV3ydf', us: 'price_1UhhnjLr632EP5z4Cub3j8WV' }
const NEW_REGIONAL_YEARLY: Record<RegionalTier, { ee: string, us: string }> = {
  p85: { ee: 'price_1UhhnhGH46eYKnWwnoSE6OBn', us: 'price_1UhhnkLr632EP5z4NLywmGbN' },
  p70: { ee: 'price_1UhhniGH46eYKnWw7zXrHAi7', us: 'price_1UhhnkLr632EP5z4xmGlgi3n' },
  p60: { ee: 'price_1UhhniGH46eYKnWwXkuz64Mb', us: 'price_1UhhnlLr632EP5z4zIAjTclT' },
  p50: { ee: 'price_1UhhnjGH46eYKnWwtGzmCL6g', us: 'price_1UhhnmLr632EP5z4RmBpxoP6' },
}
const REGIONAL_TIERS = Object.keys(OLD_REGIONAL) as RegionalTier[]
const OLD_YEARLY_IDS = [OLD.price_y_id, OLD.price_y_id_us, ...REGIONAL_TIERS.flatMap(tier => [OLD_REGIONAL[tier].price_y_id, OLD_REGIONAL[tier].price_y_id_us])]

interface PlanRow {
  price_m: number
  price_y: number
  price_m_id: string
  price_y_id: string
  price_m_id_us: string
  price_y_id_us: string
  stripe_id: string
  stripe_id_us: string
  alt_price_m_ids: string[]
  alt_price_y_ids: string[]
  regional_price_ids: Record<string, TierIds>
  price_amounts: Record<string, number>
  name: string
}

describe('Solo yearly 2-months-free migration', () => {
  let pool: Pool
  let client: PoolClient

  const planRow = async (stripeId: string) => {
    const result = await client.query<PlanRow>(`
      SELECT price_m::float8 AS price_m, price_y::float8 AS price_y, price_m_id, price_y_id, price_m_id_us, price_y_id_us, stripe_id, stripe_id_us,
        alt_price_m_ids, alt_price_y_ids, regional_price_ids, price_amounts, name
      FROM public.plans WHERE stripe_id = $1
    `, [stripeId])
    expect(result.rowCount).toBe(1)
    return result.rows[0]
  }

  beforeAll(() => {
    pool = new Pool({ connectionString: POSTGRES_URL })
  })

  beforeEach(async () => {
    client = await pool.connect()
    await client.query('BEGIN')
    // A copy of the seeded Solo plan in its production 2026-10 state (the seeded row keeps its test IDs).
    await client.query(`
      INSERT INTO public.plans
      SELECT (jsonb_populate_record(NULL::public.plans, to_jsonb(p) || jsonb_build_object(
        'id', gen_random_uuid(),
        'name', 'Solo prod fixture',
        'stripe_id', $1::text,
        'price_m', 14,
        'price_y', 146,
        'price_m_id', $2::text,
        'price_y_id', $3::text,
        'price_m_id_us', $4::text,
        'price_y_id_us', $5::text,
        'alt_price_m_ids', '["price_legacy_solo_m"]'::jsonb,
        'alt_price_y_ids', '["price_legacy_solo_y"]'::jsonb,
        'regional_price_ids', $6::jsonb
      ))).*
      FROM public.plans p WHERE p.name = 'Solo'
    `, [PROD_SOLO_PRODUCT, OLD.price_m_id, OLD.price_y_id, OLD.price_m_id_us, OLD.price_y_id_us, JSON.stringify(OLD_REGIONAL)])
  })

  afterEach(async () => {
    if (!client)
      return
    await client.query('ROLLBACK')
    client.release()
  })

  afterAll(async () => {
    await pool.end()
  })

  it('sells the new yearly prices and keeps the monthly ones', async () => {
    const seededBefore = await client.query('SELECT to_jsonb(p) - \'updated_at\' AS row FROM public.plans p WHERE name = \'Solo\'')
    await runSqlScript(client, MIGRATION_SQL)
    const plan = await planRow(PROD_SOLO_PRODUCT)

    expect(plan.price_m).toBe(14)
    expect(plan.price_y).toBe(140)
    expect(plan.price_m_id).toBe(OLD.price_m_id)
    expect(plan.price_m_id_us).toBe(OLD.price_m_id_us)
    // Full price, as checkout picks it for each billing account.
    expect(getPlanPriceId(plan, 'ee', 'year')).toBe(NEW_YEARLY.ee)
    expect(getPlanPriceId(plan, 'us', 'year')).toBe(NEW_YEARLY.us)
    expect(getPlanPriceId(plan, 'ee', 'month')).toBe(OLD.price_m_id)
    expect(getPlanPriceId(plan, 'us', 'month')).toBe(OLD.price_m_id_us)

    for (const tier of REGIONAL_TIERS) {
      expect(getRegionalPlanPriceId(plan.regional_price_ids, tier, 'ee', 'year')).toBe(NEW_REGIONAL_YEARLY[tier].ee)
      expect(getRegionalPlanPriceId(plan.regional_price_ids, tier, 'us', 'year')).toBe(NEW_REGIONAL_YEARLY[tier].us)
      expect(getRegionalPlanPriceId(plan.regional_price_ids, tier, 'ee', 'month')).toBe(OLD_REGIONAL[tier].price_m_id)
      expect(getRegionalPlanPriceId(plan.regional_price_ids, tier, 'us', 'month')).toBe(OLD_REGIONAL[tier].price_m_id_us)
    }

    // The seeded (test) Solo row does not match the live price and is left alone.
    const seededAfter = await client.query('SELECT to_jsonb(p) - \'updated_at\' AS row FROM public.plans p WHERE name = \'Solo\'')
    expect(seededAfter.rows[0].row).toEqual(seededBefore.rows[0].row)
  })

  it('keeps every replaced yearly price billed as yearly Solo', async () => {
    await runSqlScript(client, MIGRATION_SQL)
    const plan = await planRow(PROD_SOLO_PRODUCT)

    expect(plan.alt_price_y_ids).toEqual(expect.arrayContaining(['price_legacy_solo_y', ...OLD_YEARLY_IDS]))
    expect(plan.alt_price_m_ids).toEqual(expect.arrayContaining(['price_legacy_solo_m']))
    // Every replaced yearly price records the USD amount it still bills (cents per year).
    const oldYearlyCents: Record<string, number> = { p85: 12000, p70: 10000, p60: 8800, p50: 7300 }
    expect(plan.price_amounts[OLD.price_y_id]).toBe(14600)
    expect(plan.price_amounts[OLD.price_y_id_us]).toBe(14600)
    for (const tier of REGIONAL_TIERS) {
      expect(plan.price_amounts[OLD_REGIONAL[tier].price_y_id]).toBe(oldYearlyCents[tier])
      expect(plan.price_amounts[OLD_REGIONAL[tier].price_y_id_us]).toBe(oldYearlyCents[tier])
    }
    // Current regional prices record what they bill too (rounded per tier), monthly and the new yearly (10x).
    const monthlyCents: Record<string, number> = { p85: 1200, p70: 1000, p60: 800, p50: 700 }
    for (const tier of REGIONAL_TIERS) {
      expect(plan.price_amounts[OLD_REGIONAL[tier].price_m_id]).toBe(monthlyCents[tier])
      expect(plan.price_amounts[OLD_REGIONAL[tier].price_m_id_us]).toBe(monthlyCents[tier])
      expect(plan.price_amounts[NEW_REGIONAL_YEARLY[tier].ee]).toBe(monthlyCents[tier] * 10)
      expect(plan.price_amounts[NEW_REGIONAL_YEARLY[tier].us]).toBe(monthlyCents[tier] * 10)
    }
    // Full prices are exactly the plan price.
    expect(plan.price_amounts[NEW_YEARLY.ee]).toBeUndefined()
    expect(plan.price_amounts[OLD.price_m_id]).toBeUndefined()
    expect(plan.alt_price_y_ids).not.toContain(NEW_YEARLY.ee)
    expect(plan.alt_price_y_ids).not.toContain(NEW_YEARLY.us)

    // An existing subscriber still on an old yearly price (full or regional) is still yearly Solo.
    // Its own customer and org, created in this transaction: no shared seed billing row is touched.
    const customerId = `cus_solo_yearly_${randomUUID()}`
    const orgId = randomUUID()
    await client.query(`INSERT INTO public.stripe_info (customer_id, status, product_id, price_id) VALUES ($1, 'succeeded', $2, $3)`, [customerId, PROD_SOLO_PRODUCT, OLD.price_y_id])
    await client.query(`
      INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
      VALUES ($1::uuid, $2::uuid, 'Solo yearly migration test org', 'solo-yearly-migration@example.com', $3)
    `, [orgId, USER_ID, customerId])
    for (const priceId of [OLD.price_y_id, OLD_REGIONAL.p60.price_y_id, OLD_REGIONAL.p50.price_y_id_us]) {
      await client.query('UPDATE public.stripe_info SET price_id = $1 WHERE customer_id = $2', [priceId, customerId])
      const yearly = await client.query('SELECT public.is_org_yearly($1::uuid) AS yearly', [orgId])
      expect(yearly.rows[0].yearly, priceId).toBe(true)
    }
    // A monthly price is not yearly: the check is not trivially true.
    await client.query('UPDATE public.stripe_info SET price_id = $1 WHERE customer_id = $2', [OLD.price_m_id, customerId])
    const monthly = await client.query('SELECT public.is_org_yearly($1::uuid) AS yearly', [orgId])
    expect(monthly.rows[0].yearly).toBe(false)
  })

  it('values regional and replaced prices at what they bill', async () => {
    await runSqlScript(client, MIGRATION_SQL)
    const plan = await planRow(PROD_SOLO_PRODUCT)
    const sub = (price_id: string) => ({ is_good_plan: true, paid_at: '2026-11-01T00:00:00.000Z', price_id, product_id: PROD_SOLO_PRODUCT, status: 'succeeded' })
    const move = (from: string, to: string) => stripeEventTestUtils.classifyRevenueMovement(sub(from) as any, sub(to) as any, [plan] as any)

    // Old full-price yearly ($146) and old p50 yearly ($73) keep their real MRR; new prices use the plan.
    expect(move(OLD.price_y_id, NEW_YEARLY.ee)).toMatchObject({ currentMrr: 146 / 12, nextMrr: 140 / 12 })
    expect(move(OLD_REGIONAL.p50.price_y_id_us, NEW_REGIONAL_YEARLY.p50.us)).toMatchObject({ currentMrr: 73 / 12, nextMrr: 70 / 12 })
    // p85 yearly bills $120 before and after: no movement.
    expect(move(OLD_REGIONAL.p85.price_y_id, NEW_REGIONAL_YEARLY.p85.ee)).toMatchObject({ currentMrr: 10, nextMrr: 10, expansionMrr: 0, contractionMrr: 0 })
    // p60 monthly bills $8, not 60% of $14.
    expect(move(OLD_REGIONAL.p60.price_m_id, NEW_REGIONAL_YEARLY.p60.ee)).toMatchObject({ currentMrr: 8, nextMrr: 80 / 12 })
    // Old p50 yearly ($73/yr) to p50 monthly ($7/mo) is an expansion, not a contraction.
    expect(move(OLD_REGIONAL.p50.price_y_id, OLD_REGIONAL.p50.price_m_id)).toMatchObject({ currentMrr: 73 / 12, nextMrr: 7, expansionMrr: 7 - 73 / 12, contractionMrr: 0 })
  })

  it('is a no-op when it runs again', async () => {
    await runSqlScript(client, MIGRATION_SQL)
    const first = await planRow(PROD_SOLO_PRODUCT)
    // Several statements return one result each: only the plans UPDATE matters here.
    const rerun = [await runSqlScript(client, MIGRATION_SQL)].flat()
    expect(rerun.find(result => result.command === 'UPDATE')?.rowCount).toBe(0)
    expect(await planRow(PROD_SOLO_PRODUCT)).toEqual(first)
  })
})
