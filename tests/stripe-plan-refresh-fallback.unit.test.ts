import type Stripe from 'stripe'
import type { StripeData } from '../supabase/functions/_backend/utils/stripe.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { extractDataEvent } from '../supabase/functions/_backend/utils/stripe_event.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const CUSTOMER_ID = 'cus_created_or_updated_fallback'
const ORG_ID = '00000000-0000-4000-8000-00000000b001'
const SUBSCRIPTION_ID = 'sub_created_or_updated_fallback'

const TEAM_PRODUCT_ID = 'prod_team'
const MAKER_PRODUCT_ID = 'prod_maker'
const SOLO_PRODUCT_ID = 'prod_solo'
const TEAM_PRICE_ID = 'price_team'
const MAKER_PRICE_ID = 'price_maker'
const SOLO_PRICE_ID = 'price_solo'

const SOLO_PLAN = {
  name: 'Solo',
  stripe_id: SOLO_PRODUCT_ID,
  stripe_id_us: null,
  price_m: 14,
  price_y: 146,
  price_m_id: SOLO_PRICE_ID,
  price_y_id: 'price_solo_y',
  price_m_id_us: null,
  price_y_id_us: null,
  alt_price_m_ids: [],
  alt_price_y_ids: [],
  regional_price_ids: null,
}

const TEAM_PLAN = {
  name: 'Team',
  stripe_id: TEAM_PRODUCT_ID,
  stripe_id_us: null,
  price_m: 99,
  price_y: 999,
  price_m_id: TEAM_PRICE_ID,
  price_y_id: 'price_team_y',
  price_m_id_us: null,
  price_y_id_us: null,
  alt_price_m_ids: [],
  alt_price_y_ids: [],
  regional_price_ids: null,
}

const MAKER_PLAN = {
  name: 'Maker',
  stripe_id: MAKER_PRODUCT_ID,
  stripe_id_us: null,
  price_m: 29,
  price_y: 290,
  price_m_id: MAKER_PRICE_ID,
  price_y_id: 'price_maker_y',
  price_m_id_us: null,
  price_y_id_us: null,
  alt_price_m_ids: [],
  alt_price_y_ids: [],
  regional_price_ids: null,
}

const REVENUE_PLANS = [SOLO_PLAN, MAKER_PLAN, TEAM_PLAN]

const checkPlanStatusOnly = vi.hoisted(() => vi.fn())
const queueCalls = vi.hoisted(() => [] as unknown[][])
const pgClientQuery = vi.hoisted(() => vi.fn())

vi.mock('../supabase/functions/_backend/utils/plans.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../supabase/functions/_backend/utils/plans.ts')>()
  return {
    ...mod,
    checkPlanStatusOnly,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>()
  return {
    ...mod,
    queryPlanByProductId: vi.fn(async (_pg: unknown, productId: string) => {
      if (productId === SOLO_PRODUCT_ID)
        return SOLO_PLAN
      if (productId === MAKER_PRODUCT_ID)
        return MAKER_PLAN
      return TEAM_PLAN
    }),
  }
})

vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({
  groupIdentifyPosthog: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({
  purgeOnPremCacheForOrg: vi.fn().mockResolvedValue(undefined),
  purgePlanCacheForOrg: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  isBentoConfigured: vi.fn(() => false),
  syncBentoSubscriberTags: vi.fn().mockResolvedValue(undefined),
  trackBentoEvent: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../supabase/functions/_backend/utils/supabase.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../supabase/functions/_backend/utils/supabase.ts')>()
  return {
    ...mod,
    customerToSegmentOrg: vi.fn(async () => ({ plan: 'team' })),
  }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>()
  const makeClient = () => mockPgClient((sql, params) => pgClientQuery(sql, params ? [...params] : []))
  const checkoutPgClient = vi.fn(async () => makeClient())
  return {
    ...mod,
    getPgClient: vi.fn(async () => makeClient()),
    closeClient: vi.fn(),
    checkoutPgClient,
    beginWriteTransaction: vi.fn(async () => {}),
    releasePgClient: vi.fn(),
    withPgTransaction: vi.fn(async (pg: unknown, run: (client: unknown) => unknown) => run(pg)),
    getPgExecutor: vi.fn((pg: unknown) => pg ?? makeClient()),
  }
})

import { stripeEventTestUtils } from '../supabase/functions/_backend/triggers/stripe_event.ts'

const { createdOrUpdated, refreshPlanStatusAfterStripeSubscriptionChange, resolveActiveSubscriptionStatus } = stripeEventTestUtils

function makeStripeEvent(): Stripe.CustomerSubscriptionUpdatedEvent {
  return {
    data: {
      object: {
        customer: CUSTOMER_ID,
        id: SUBSCRIPTION_ID,
        items: {
          data: [{
            current_period_end: Math.floor(Date.now() / 1000) + 86_400,
            current_period_start: Math.floor(Date.now() / 1000) - 86_400,
            plan: {
              id: TEAM_PRICE_ID,
              interval: 'month',
              product: TEAM_PRODUCT_ID,
              usage_type: 'licensed',
            },
          }],
        },
        status: 'active',
      },
      previous_attributes: {
        items: {
          data: [{
            current_period_end: Math.floor(Date.now() / 1000) + 86_400,
            current_period_start: Math.floor(Date.now() / 1000) - 86_400,
            plan: {
              id: MAKER_PRICE_ID,
              interval: 'month',
              product: MAKER_PRODUCT_ID,
              usage_type: 'licensed',
            },
          }],
        },
      },
    },
    type: 'customer.subscription.updated',
  } as Stripe.CustomerSubscriptionUpdatedEvent
}

function makeContext(stripeEventId: string) {
  const variables = new Map<string, unknown>([
    ['requestId', 'stripe-plan-refresh-fallback'],
    ['stripeEvent', { id: stripeEventId, type: 'customer.subscription.updated' }],
  ])
  return {
    env: { SUPABASE_DB_URL: 'postgresql://unit.test/db' },
    get: (key: string) => variables.get(key),
    set: (key: string, value: unknown) => {
      variables.set(key, value)
    },
    req: { header: () => undefined, raw: { headers: new Headers() } },
    res: { headers: new Headers() },
  } as any
}

function setupPgMock(options?: {
  processedStripeEventInserts?: number
  touchThrows?: boolean
  lockedStatus?: string | null
  stripeUpdates?: Array<{ sql: string, params: unknown[] }>
}) {
  let statsTouchCalls = 0
  pgClientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
    const normalized = sql.replace(/\s+/g, ' ').trim()
    if (normalized.includes('FROM public.plans')) {
      const plans = sql.includes('name = ANY') ? REVENUE_PLANS : [SOLO_PLAN, MAKER_PLAN, TEAM_PLAN]
      return { rows: sql.includes('pg_catalog.to_json') ? plans.map(row => ({ row })) : plans }
    }
    if (normalized.includes('SELECT last_stripe_event_at'))
      return { rows: [{ last_stripe_event_at: null, past_due_at: null, status: options && 'lockedStatus' in options ? options.lockedStatus : 'succeeded', paid_at: null }], rowCount: 1 }
    if (normalized.includes('INSERT INTO public.processed_stripe_events')) {
      const inserted = options?.processedStripeEventInserts ?? 0
      return { rows: inserted > 0 ? [{ ok: 1 }] : [], rowCount: inserted }
    }
    if (normalized.includes('UPDATE public.stripe_info')) {
      options?.stripeUpdates?.push({ sql: normalized, params: params ?? [] })
      return { rows: [], rowCount: 1 }
    }
    if (normalized.includes('queue_cron_stat_org_for_org')) {
      queueCalls.push(params ?? [])
      return { rows: [{ ok: null }], rowCount: 1 }
    }
    if (normalized.includes('org_stats_refresh_state')) {
      statsTouchCalls++
      if (options?.touchThrows && statsTouchCalls === 1)
        throw new Error('touch failed')
      return { rows: [], rowCount: 1 }
    }
    if (normalized === 'ROLLBACK' || normalized === 'COMMIT' || normalized === 'BEGIN')
      return { rows: [], rowCount: 0 }
    return { rows: [], rowCount: 0 }
  })
}

function invokeCreatedOrUpdatedForFixture(stripeEventId: string, originalStatus: StripeData['data']['status'] | null = 'updated') {
  const c = makeContext(stripeEventId)
  const stripeData = extractDataEvent(c, makeStripeEvent())
  const currentStripeInfo = {
    customer_id: CUSTOMER_ID,
    product_id: MAKER_PRODUCT_ID,
    price_id: MAKER_PRICE_ID,
    status: 'succeeded',
    last_stripe_event_at: null,
  }
  if (originalStatus && stripeData.data.status) {
    stripeData.data.status = resolveActiveSubscriptionStatus(
      stripeData.data.status,
      currentStripeInfo as any,
      stripeData.data.subscription_id,
      'paid',
    )
  }
  return createdOrUpdated(
    c,
    stripeData,
    { id: ORG_ID, name: 'Test org' } as any,
    currentStripeInfo as any,
    new Date().toISOString(),
    originalStatus,
  )
}

describe('createdOrUpdated plan refresh fallback', () => {
  beforeEach(() => {
    checkPlanStatusOnly.mockReset()
    queueCalls.length = 0
    pgClientQuery.mockReset()
    setupPgMock()
  })

  it('queues cron_stat_org when plan recompute fails and still resolves', async () => {
    checkPlanStatusOnly.mockRejectedValueOnce(new Error('recompute failed'))

    await expect(invokeCreatedOrUpdatedForFixture('evt_recompute_fail')).resolves.toBeUndefined()

    expect(checkPlanStatusOnly).toHaveBeenCalled()
    expect(queueCalls).toContainEqual([ORG_ID, CUSTOMER_ID])
  })

  it('still resolves when stats refresh touch throws before recompute', async () => {
    checkPlanStatusOnly.mockResolvedValue(undefined)
    setupPgMock({ touchThrows: true })

    await expect(invokeCreatedOrUpdatedForFixture('evt_touch_fail')).resolves.toBeUndefined()

    expect(checkPlanStatusOnly).not.toHaveBeenCalled()
    expect(queueCalls).toContainEqual([ORG_ID, CUSTOMER_ID])
  })

  it('recomputes after applied Stripe persist (not duplicate)', async () => {
    checkPlanStatusOnly.mockResolvedValue(undefined)
    setupPgMock({ processedStripeEventInserts: 1 })

    await expect(invokeCreatedOrUpdatedForFixture('evt_applied')).resolves.toBeUndefined()

    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })

  it('still resolves when recompute and queue both fail', async () => {
    checkPlanStatusOnly.mockRejectedValueOnce(new Error('recompute failed'))
    const sqlCalls: string[] = []
    pgClientQuery.mockImplementation(async (sql: string, _params?: unknown[]) => {
      sqlCalls.push(sql)
      const normalized = sql.replace(/\s+/g, ' ').trim()
      if (normalized.includes('FROM public.plans')) {
        const plans = sql.includes('name = ANY') ? REVENUE_PLANS : [TEAM_PLAN, MAKER_PLAN]
        return { rows: sql.includes('pg_catalog.to_json') ? plans.map(row => ({ row })) : plans }
      }
      if (normalized.includes('SELECT last_stripe_event_at'))
        return { rows: [{ last_stripe_event_at: null, past_due_at: null, status: 'succeeded', paid_at: null }], rowCount: 1 }
      if (normalized.includes('INSERT INTO public.processed_stripe_events'))
        return { rows: [], rowCount: 0 }
      if (normalized.includes('queue_cron_stat_org_for_org'))
        throw new Error('queue failed')
      if (normalized.includes('org_stats_refresh_state'))
        return { rows: [], rowCount: 1 }
      if (normalized === 'ROLLBACK' || normalized === 'COMMIT' || normalized === 'BEGIN')
        return { rows: [], rowCount: 0 }
      return { rows: [], rowCount: 0 }
    })

    const c = makeContext('evt_queue_fail')
    const stripeData = extractDataEvent(c, makeStripeEvent())
    const currentStripeInfo = {
      customer_id: CUSTOMER_ID,
      product_id: MAKER_PRODUCT_ID,
      price_id: MAKER_PRICE_ID,
      status: 'succeeded',
      last_stripe_event_at: null,
    }

    await expect(createdOrUpdated(
      c,
      stripeData,
      { id: ORG_ID, name: 'Test org' } as any,
      currentStripeInfo as any,
      new Date().toISOString(),
      'updated',
    )).resolves.toBeUndefined()

    const markerIndex = sqlCalls.findIndex(sql => sql.includes('stats_refresh_requested_at'))
    const queueIndex = sqlCalls.findIndex(sql => sql.includes('queue_cron_stat_org_for_org'))
    expect(markerIndex).toBeGreaterThanOrEqual(0)
    expect(queueIndex).toBeGreaterThanOrEqual(0)
    expect(markerIndex).toBeLessThan(queueIndex)
  })

  it('resets exceeded flags and recomputes plan status on Solo trial to Solo monthly conversion', async () => {
    checkPlanStatusOnly.mockResolvedValue(undefined)
    const stripeUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, lockedStatus: null, stripeUpdates })

    const c = makeContext('evt_solo_trial_convert')
    const periodStart = Math.floor(Date.now() / 1000)
    const periodEnd = periodStart + 30 * 24 * 60 * 60
    const stripeData = extractDataEvent(c, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'active',
          items: {
            data: [{
              current_period_start: periodStart,
              current_period_end: periodEnd,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.created',
    } as any)
    const currentStripeInfo = {
      customer_id: CUSTOMER_ID,
      product_id: SOLO_PRODUCT_ID,
      price_id: null,
      status: null,
      subscription_id: null,
      subscription_anchor_start: '2026-06-01 00:00:00+00',
      subscription_anchor_end: '2026-07-01 00:00:00+00',
      build_time_exceeded: true,
      is_good_plan: false,
      last_stripe_event_at: null,
    }
    const originalStatus = stripeData.data.status
    stripeData.data.status = resolveActiveSubscriptionStatus(
      originalStatus!,
      currentStripeInfo as any,
      stripeData.data.subscription_id,
      'paid',
    )

    await expect(createdOrUpdated(
      c,
      stripeData,
      { id: ORG_ID, name: 'Test org' } as any,
      currentStripeInfo as any,
      new Date().toISOString(),
      originalStatus,
    )).resolves.toBeUndefined()

    const subscriptionUpdate = stripeUpdates.find(update => update.sql.includes('"product_id" ='))
    expect(subscriptionUpdate).toBeDefined()
    expect(subscriptionUpdate!.sql).toContain('"is_good_plan" =')
    expect(subscriptionUpdate!.sql).toContain('"mau_exceeded" =')
    expect(subscriptionUpdate!.sql).toContain('"storage_exceeded" =')
    expect(subscriptionUpdate!.sql).toContain('"bandwidth_exceeded" =')
    expect(subscriptionUpdate!.sql).toContain('"build_time_exceeded" =')
    expect(subscriptionUpdate!.sql).toContain('"terminal_time_exceeded" =')
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })

  it('queues cron_stat_org fallback on Solo trial conversion when recompute fails', async () => {
    checkPlanStatusOnly.mockRejectedValueOnce(new Error('recompute failed'))
    const stripeUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, lockedStatus: null, stripeUpdates })

    const c = makeContext('evt_solo_trial_convert_fallback')
    const periodStart = Math.floor(Date.now() / 1000)
    const periodEnd = periodStart + 30 * 24 * 60 * 60
    const stripeData = extractDataEvent(c, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'active',
          items: {
            data: [{
              current_period_start: periodStart,
              current_period_end: periodEnd,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.created',
    } as any)
    const currentStripeInfo = {
      customer_id: CUSTOMER_ID,
      product_id: SOLO_PRODUCT_ID,
      price_id: null,
      status: null,
      subscription_id: null,
      subscription_anchor_start: '2026-06-01 00:00:00+00',
      subscription_anchor_end: '2026-07-01 00:00:00+00',
      build_time_exceeded: true,
      is_good_plan: false,
      last_stripe_event_at: null,
    }
    const originalStatus = stripeData.data.status
    stripeData.data.status = resolveActiveSubscriptionStatus(
      originalStatus!,
      currentStripeInfo as any,
      stripeData.data.subscription_id,
      'paid',
    )

    await expect(createdOrUpdated(
      c,
      stripeData,
      { id: ORG_ID, name: 'Test org' } as any,
      currentStripeInfo as any,
      new Date().toISOString(),
      originalStatus,
    )).resolves.toBeUndefined()

    const subscriptionUpdate = stripeUpdates.find(update => update.sql.includes('"product_id" ='))
    expect(subscriptionUpdate).toBeDefined()
    expect(subscriptionUpdate!.sql).toContain('"build_time_exceeded" =')
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
    expect(queueCalls).toContainEqual([ORG_ID, CUSTOMER_ID])
  })

  it('does not reset quota flags on metadata-only, unpaid created, or past_due updates', async () => {
    checkPlanStatusOnly.mockResolvedValue(undefined)
    const assertNoQuotaReset = (sql: string) => {
      expect(sql).not.toContain('"build_time_exceeded"')
      expect(sql).not.toContain('"terminal_time_exceeded"')
      expect(sql).not.toContain('"mau_exceeded"')
      expect(sql).not.toContain('"storage_exceeded"')
      expect(sql).not.toContain('"bandwidth_exceeded"')
      expect(sql).not.toContain('"is_good_plan"')
    }

    const periodStartSec = Math.floor(Date.parse('2026-06-03T00:00:00.000Z') / 1000)
    const periodEndSec = Math.floor(Date.parse('2026-07-03T00:00:00.000Z') / 1000)

    // 1. Metadata-only customer.subscription.updated (unchanged plan, price, anchors, status succeeded)
    const metadataUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, stripeUpdates: metadataUpdates })
    const cMeta = makeContext('evt_metadata_only')
    const metaData = extractDataEvent(cMeta, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'active',
          items: {
            data: [{
              current_period_start: periodStartSec,
              current_period_end: periodEndSec,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)
    const metaStripeInfo = {
      customer_id: CUSTOMER_ID,
      product_id: SOLO_PRODUCT_ID,
      price_id: SOLO_PRICE_ID,
      status: 'succeeded',
      subscription_id: SUBSCRIPTION_ID,
      subscription_anchor_start: '2026-06-03 00:00:00+00',
      subscription_anchor_end: '2026-07-03 00:00:00+00',
      extra_mau: 0,
      last_stripe_event_at: null,
    }
    metaData.data.status = resolveActiveSubscriptionStatus('updated', metaStripeInfo as any, SUBSCRIPTION_ID, 'paid')
    await createdOrUpdated(cMeta, metaData, { id: ORG_ID, name: 'Test org' } as any, metaStripeInfo as any, new Date().toISOString(), 'updated')
    expect(metadataUpdates).toHaveLength(1)
    assertNoQuotaReset(metadataUpdates[0]!.sql)
    expect(checkPlanStatusOnly).not.toHaveBeenCalled()

    // 2. Unpaid customer.subscription.created (processing payment)
    const unpaidUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, lockedStatus: null, stripeUpdates: unpaidUpdates })
    const cUnpaid = makeContext('evt_unpaid_created')
    const unpaidData = extractDataEvent(cUnpaid, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'active',
          items: {
            data: [{
              current_period_start: periodStartSec,
              current_period_end: periodEndSec,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.created',
    } as any)
    const unpaidStripeInfo = {
      customer_id: CUSTOMER_ID,
      product_id: SOLO_PRODUCT_ID,
      price_id: null,
      status: null,
      subscription_id: null,
      last_stripe_event_at: null,
    }
    unpaidData.data.status = resolveActiveSubscriptionStatus('created', unpaidStripeInfo as any, SUBSCRIPTION_ID, 'unpaid')
    await createdOrUpdated(cUnpaid, unpaidData, { id: ORG_ID, name: 'Test org' } as any, unpaidStripeInfo as any, new Date().toISOString(), 'created')
    expect(unpaidUpdates).toHaveLength(1)
    assertNoQuotaReset(unpaidUpdates[0]!.sql)
    expect(checkPlanStatusOnly).not.toHaveBeenCalled()

    // 3. past_due subscription update
    const pastDueUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, stripeUpdates: pastDueUpdates })
    const cPastDue = makeContext('evt_past_due')
    const pastDueData = extractDataEvent(cPastDue, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'past_due',
          items: {
            data: [{
              current_period_start: periodStartSec,
              current_period_end: periodEndSec,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)
    pastDueData.data.status = resolveActiveSubscriptionStatus('past_due', metaStripeInfo as any, SUBSCRIPTION_ID, 'unpaid')
    await createdOrUpdated(cPastDue, pastDueData, { id: ORG_ID, name: 'Test org' } as any, metaStripeInfo as any, new Date().toISOString(), 'past_due')
    expect(pastDueUpdates).toHaveLength(1)
    assertNoQuotaReset(pastDueUpdates[0]!.sql)
    expect(checkPlanStatusOnly).not.toHaveBeenCalled()
  })

  it('refreshes and resets exceeded flags when a past_due renewal recovers via active subscription update', async () => {
    checkPlanStatusOnly.mockResolvedValue(undefined)
    const oldStartIso = '2026-05-03 00:00:00+00'
    const oldEndIso = '2026-06-03 00:00:00+00'
    const newStartSec = Math.floor(Date.parse('2026-06-03T00:00:00.000Z') / 1000)
    const newEndSec = Math.floor(Date.parse('2026-07-03T00:00:00.000Z') / 1000)

    // Step A: renewal enters past_due with new cycle anchors -> must NOT reset flags or recompute.
    const pastDueUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, stripeUpdates: pastDueUpdates })
    const cPastDue = makeContext('evt_past_due_renewal')
    const pastDueData = extractDataEvent(cPastDue, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'past_due',
          items: {
            data: [{
              current_period_start: newStartSec,
              current_period_end: newEndSec,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)
    const beforeRenewalInfo = {
      customer_id: CUSTOMER_ID,
      product_id: SOLO_PRODUCT_ID,
      price_id: SOLO_PRICE_ID,
      status: 'succeeded',
      subscription_id: SUBSCRIPTION_ID,
      subscription_anchor_start: oldStartIso,
      subscription_anchor_end: oldEndIso,
      extra_mau: 0,
      past_due_at: null,
      build_time_exceeded: true,
      is_good_plan: false,
      last_stripe_event_at: null,
    }
    pastDueData.data.status = resolveActiveSubscriptionStatus('past_due', beforeRenewalInfo as any, SUBSCRIPTION_ID, 'unpaid')
    const pastDueOccurredAt = '2026-06-03T00:05:00.000Z'
    await createdOrUpdated(cPastDue, pastDueData, { id: ORG_ID, name: 'Test org' } as any, beforeRenewalInfo as any, pastDueOccurredAt, 'past_due')
    expect(pastDueUpdates).toHaveLength(1)
    expect(pastDueUpdates[0]!.sql).not.toContain('"build_time_exceeded"')
    expect(checkPlanStatusOnly).not.toHaveBeenCalled()

    // Step B: payment succeeds and subscription.updated becomes active with the same anchors -> must reset and recompute.
    const recoveryUpdates: Array<{ sql: string, params: unknown[] }> = []
    setupPgMock({ processedStripeEventInserts: 1, stripeUpdates: recoveryUpdates })
    const cRecovery = makeContext('evt_past_due_recovery')
    const recoveryData = extractDataEvent(cRecovery, {
      data: {
        object: {
          customer: CUSTOMER_ID,
          id: SUBSCRIPTION_ID,
          status: 'active',
          items: {
            data: [{
              current_period_start: newStartSec,
              current_period_end: newEndSec,
              plan: {
                id: SOLO_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)
    const duringPastDueInfo = {
      ...beforeRenewalInfo,
      subscription_anchor_start: '2026-06-03 00:00:00+00',
      subscription_anchor_end: '2026-07-03 00:00:00+00',
      past_due_at: pastDueOccurredAt,
      last_stripe_event_at: pastDueOccurredAt,
    }
    recoveryData.data.status = resolveActiveSubscriptionStatus('updated', duringPastDueInfo as any, SUBSCRIPTION_ID, 'paid')
    await createdOrUpdated(cRecovery, recoveryData, { id: ORG_ID, name: 'Test org' } as any, duringPastDueInfo as any, '2026-06-04T00:00:00.000Z', 'updated')

    const subscriptionUpdate = recoveryUpdates.find(update => update.sql.includes('"is_good_plan" ='))
    expect(subscriptionUpdate).toBeDefined()
    expect(subscriptionUpdate!.sql).toContain('"build_time_exceeded" =')
    expect(subscriptionUpdate!.sql).toContain('"terminal_time_exceeded" =')
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })
})

describe('refreshPlanStatusAfterStripeSubscriptionChange duplicate and stale', () => {
  const stripeData = {
    data: {
      customer_id: CUSTOMER_ID,
      product_id: TEAM_PRODUCT_ID,
      price_id: TEAM_PRICE_ID,
    },
    previousProductId: MAKER_PRODUCT_ID,
    previousPriceId: MAKER_PRICE_ID,
  } as StripeData

  beforeEach(() => {
    checkPlanStatusOnly.mockReset()
    checkPlanStatusOnly.mockResolvedValue(undefined)
    pgClientQuery.mockReset()
    setupPgMock()
  })

  it('recomputes after duplicate persist outcome', async () => {
    await refreshPlanStatusAfterStripeSubscriptionChange(
      makeContext('evt_duplicate'),
      { id: ORG_ID, name: 'Test org' } as any,
      stripeData,
      'duplicate',
      { product_id: MAKER_PRODUCT_ID, price_id: MAKER_PRICE_ID },
    )
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })

  it('recomputes after stale persist outcome', async () => {
    await refreshPlanStatusAfterStripeSubscriptionChange(
      makeContext('evt_stale'),
      { id: ORG_ID, name: 'Test org' } as any,
      stripeData,
      'stale',
      { product_id: MAKER_PRODUCT_ID, price_id: MAKER_PRICE_ID },
    )
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })

  it('recomputes after applied persist outcome', async () => {
    await refreshPlanStatusAfterStripeSubscriptionChange(
      makeContext('evt_applied'),
      { id: ORG_ID, name: 'Test org' } as any,
      stripeData,
      'applied',
      { product_id: MAKER_PRODUCT_ID, price_id: MAKER_PRICE_ID },
    )
    expect(checkPlanStatusOnly).toHaveBeenCalledOnce()
  })
})