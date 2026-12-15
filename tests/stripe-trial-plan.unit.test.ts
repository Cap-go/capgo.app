import type Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelDuplicateTrialPlanSchedules,
  cancelTrialPlan,
  hasActiveCardTrial,
  isOrgRequiringCardForTrial,
  isTrialPlanFirstInvoiceUnpaid,
  releaseTrialPlanSchedule,
  cancelTrialPlanScheduleForSubscription,
  createStartNowSubscription,
  findPendingTrialPlanSchedule,
  getTrialPlanPriceId,
  getTrialPlanSummary,
  listSchedulableTrialPlans,
  getTrialPlanStartDate,
  getTrialPriceTier,
  holdTrialPlanLock,
  settleTrialPlanFirstInvoice,
  startTrialWithCard,
  syncPendingTrialPlanScheduleWithTrialAt,
  syncTrialPlanScheduleForCustomer,
} from '../supabase/functions/_backend/utils/stripe_trial_plan.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const USER_ID = '00000000-0000-4000-8000-000000000002'
const CREATOR_ID = '00000000-0000-4000-8000-000000000003'
const ATTEMPT_COMMITTED = '00000000-0000-4000-8000-000000000010'
const ATTEMPT_LOST = '00000000-0000-4000-8000-000000000011'
const ATTEMPT_ACCEPTED = '00000000-0000-4000-8000-000000000012'
const ATTEMPT_NEW = '00000000-0000-4000-8000-000000000013'

const effects = vi.hoisted(() => ({
  logError: vi.fn(),
  plan: vi.fn(async (..._args: any[]) => true),
  onPrem: vi.fn(async (..._args: any[]) => true),
  tags: vi.fn(),
  event: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/logging.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/logging.ts')>(),
  cloudlogErr: effects.logError,
}))
vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({
  purgePlanCacheForApps: effects.plan,
  purgeOnPremCacheForApps: effects.onPrem,
}))
vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  syncBentoSubscriberTags: effects.tags,
  trackBentoEvent: effects.event,
  sendClaimedBentoEvent: effects.event,
}))

const billingAccountMock = vi.hoisted(() => ({ account: 'ee' as 'ee' | 'us' }))
const stripeClientMock = vi.hoisted(() => ({
  lastAccount: null as 'ee' | 'us' | null,
  stripe: null as Stripe | null,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>()
  return {
    ...original,
    getBillingAccountForCustomer: vi.fn(async () => billingAccountMock.account),
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  findInvoiceForCharge: vi.fn(async (stripe: Stripe) => stripe.invoices.retrieve('in_1')),
  getStripe: vi.fn((_c: unknown, account: 'ee' | 'us') => {
    stripeClientMock.lastAccount = account
    return stripeClientMock.stripe
  }),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>()
  const { mockPgClient: createMockPgClient } = await import('./support/reylo-mock-client.ts')
  const client = createMockPgClient(vi.fn(async (text: string) => {
    if (text.includes('pg_advisory'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    if (text.trim() === 'SELECT 1 AS ok')
      return { rows: [{ ok: 1 }] }
    return { rows: [] }
  }))
  return {
    ...original,
    getPgClient: vi.fn(async () => ({})),
    checkoutPgClient: vi.fn(async () => client),
    releasePgClient: vi.fn(),
    closeClient: vi.fn(),
  }
})

// When set, answers the direct-Postgres reads (as the rows of each statement).
const adminRows = vi.hoisted(() => ({ transactions: [] as string[][], override: null as null | ((text: string, params?: readonly unknown[]) => unknown[]) }))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>()
  const { mockPgClient: createMockPgClient } = await import('./support/reylo-mock-client.ts')
  const normalizeAdminRows = (text: string, rawRows: unknown[]): Record<string, unknown>[] => {
    if (rawRows.length === 0) {
      if (text.includes('pg_advisory'))
        return [{ pg_advisory_xact_lock: '' }]
      if (text.trim() === 'SELECT 1 AS ok')
        return [{ ok: 1 }]
      return []
    }
    const rows = rawRows.map((entry) => {
      const obj = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
      return 'row' in obj && obj.row && typeof obj.row === 'object' ? obj.row as Record<string, unknown> : obj
    })
    if (text.includes('SELECT o.created_at, s.trial_at')) {
      return rows.map(r => ({
        created_at: r.created_at ?? null,
        trial_at: r.trial_at ?? null,
        paid_at: r.paid_at ?? null,
        canceled_at: r.canceled_at ?? null,
        subscription_id: r.subscription_id ?? null,
        status: r.status ?? null,
        created_by: r.created_by ?? null,
        provisioned_at: r.provisioned_at ?? null,
      }))
    }
    if (text.includes('SELECT r.activation, r.attempt_id')) {
      return rows.map(r => ({
        activation: r.activation ?? null,
        attempt_id: r.attempt_id ?? '00000000-0000-4000-8000-000000000010',
        active_product: r.active_product ?? null,
      }))
    }
    if (text.includes('SELECT p.*') && text.includes('FROM public.plans')) {
      return rows.map(r => ({
        created_at: r.created_at ?? '2025-01-01T00:00:00.000Z',
        updated_at: r.updated_at ?? '2025-01-01T00:00:00.000Z',
        name: r.name ?? 'Solo',
        description: r.description ?? '',
        price_m: r.price_m ?? 14,
        price_y: r.price_y ?? 140,
        stripe_id: r.stripe_id ?? 'prod_solo',
        id: r.id ?? 'plan_solo',
        price_m_id: r.price_m_id ?? null,
        price_y_id: r.price_y_id ?? null,
        storage: r.storage ?? 0,
        bandwidth: r.bandwidth ?? 0,
        mau: r.mau ?? 0,
        market_desc: r.market_desc ?? null,
        build_time_unit: r.build_time_unit ?? 0,
        credit_id: r.credit_id ?? null,
        native_build_concurrency: r.native_build_concurrency ?? 1,
        stripe_id_us: r.stripe_id_us ?? null,
        price_m_id_us: r.price_m_id_us ?? null,
        price_y_id_us: r.price_y_id_us ?? null,
        credit_id_us: r.credit_id_us ?? null,
        alt_price_m_ids: r.alt_price_m_ids ?? [],
        alt_price_y_ids: r.alt_price_y_ids ?? [],
        regional_price_ids: r.regional_price_ids ?? null,
        native_build_queue_priority: r.native_build_queue_priority ?? 0,
        observe_events: r.observe_events ?? 0,
        price_amounts: r.price_amounts ?? null,
        terminal_time_unit: r.terminal_time_unit ?? 0,
        terminal_concurrency: r.terminal_concurrency ?? 0,
        terminal_max_session_minutes: r.terminal_max_session_minutes ?? 0,
      }))
    }
    if (text.includes('SELECT name, price_m, stripe_id') && text.includes('FROM public.plans')) {
      return rows.map(r => ({
        name: r.name ?? 'Maker',
        price_m: r.price_m ?? 39,
        stripe_id: r.stripe_id ?? 'prod_maker',
        price_m_id: r.price_m_id ?? 'price_maker_m',
        price_y_id: r.price_y_id ?? 'price_maker_y',
        stripe_id_us: r.stripe_id_us ?? null,
        price_m_id_us: r.price_m_id_us ?? null,
        price_y_id_us: r.price_y_id_us ?? null,
        regional_price_ids: r.regional_price_ids ?? null,
      }))
    }
    if (text.includes('SELECT regional_price_ids FROM public.plans')) {
      return rows.map(r => ({ regional_price_ids: r.regional_price_ids ?? null }))
    }
    if (text.includes('SELECT 1 AS found')) {
      return rows.map(() => ({ found: 1 }))
    }
    if (text.includes('RETURNING deleted_at, billing_account')) {
      return rows.map(r => ({
        deleted_at: r.deleted_at ?? null,
        billing_account: r.billing_account ?? 'ee',
      }))
    }
    if (text.includes('wake_sync_trial_plan_schedule')) {
      return rows.map(r => ({
        customer_id: r.customer_id ?? 'cus_1',
        wake_sync_trial_plan_schedule: r.wake_sync_trial_plan_schedule ?? null,
      }))
    }
    if (text.includes('SELECT trial_at FROM public.stripe_info')) {
      return rows.map(r => ({ trial_at: r.trial_at ?? null }))
    }
    return rows
  }
  return {
    ...original,
    withRlsContext: ((...args: Parameters<typeof original.withRlsContext>) => {
      const override = adminRows.override
      if (!override)
        return original.withRlsContext(...args)
      const [, , run] = args
      const statements: string[] = []
      adminRows.transactions.push(statements)
      return run(createMockPgClient(async (text, params) => {
        statements.push(text.includes('pg_advisory_xact_lock') ? String(params?.[0]) : text)
        return { rows: normalizeAdminRows(text, override(text, params)) }
      }) as any, {} as any)
    }) as typeof original.withRlsContext,
  }
})

const context = { get: () => 'request-id' } as any

function fakeStripe(schedules: Array<Partial<Stripe.SubscriptionSchedule>>) {
  const cancel = vi.fn(async (id: string) => ({ id }))
  const list = vi.fn(async (_params: Stripe.SubscriptionScheduleListParams) => ({ data: schedules }))
  const stripe = {
    subscriptions: { list: vi.fn(async () => ({ data: [] })) },
    subscriptionSchedules: { list, cancel },
  } as unknown as Stripe
  return { stripe, cancel, list }
}

function fakeInvoiceStripe(invoice: Partial<Stripe.Invoice>, payResult: 'paid' | 'declined', subscriptionStatus: Stripe.Subscription.Status = 'active') {
  const state = { ...invoice }
  const finalizeInvoice = vi.fn(async () => Object.assign(state, { status: 'open' }))
  const pay = vi.fn(async () => {
    if (payResult === 'declined')
      throw new Error('card_declined')
    return Object.assign(state, { status: 'paid' })
  })
  const release = vi.fn(async (id: string) => ({ id, status: 'released' }))
  const stripe = {
    invoices: { list: vi.fn(async () => ({ data: [state] })), retrieve: vi.fn(async () => ({ ...state })), finalizeInvoice, pay },
    subscriptions: { retrieve: vi.fn(async (id: string) => ({ id, schedule: 'sub_sched_trial', status: subscriptionStatus, latest_invoice: 'in_1', metadata: { capgo_trial_plan: 'true' } })) },
    subscriptionSchedules: {
      release,
      retrieve: vi.fn(async (id: string) => ({ id, status: 'active', metadata: { capgo_trial_plan: 'true' } })),
    },
  } as unknown as Stripe
  return { stripe, finalizeInvoice, pay, release }
}

const trialSubscription = { id: 'sub_1', latest_invoice: 'in_1', metadata: { capgo_trial_plan: 'true' } } as unknown as Stripe.Subscription

describe('trial plan start date', () => {
  const now = Date.parse('2026-10-21T12:00:00.000Z')

  it('starts at 00:00 UTC on the trial end date, when trial access stops', () => {
    expect(getTrialPlanStartDate('2026-11-04T09:30:00.000Z', now)?.toISOString()).toBe('2026-11-04T00:00:00.000Z')
  })

  it('returns null once the trial has ended or for invalid dates', () => {
    expect(getTrialPlanStartDate('2026-10-21T23:00:00.000Z', now)).toBeNull()
    expect(getTrialPlanStartDate('2026-10-01T00:00:00.000Z', now)).toBeNull()
    expect(getTrialPlanStartDate('not a date', now)).toBeNull()
    expect(getTrialPlanStartDate(null, now)).toBeNull()
  })
})

describe('trial plan schedules', () => {
  it('only matches Capgo trial schedules that have not started, oldest first', async () => {
    const { stripe, list } = fakeStripe([
      { id: 'sub_sched_other', status: 'not_started', created: 1, metadata: {} },
      { id: 'sub_sched_done', status: 'released', created: 2, metadata: { capgo_trial_plan: 'true' } },
      { id: 'sub_sched_newer', status: 'not_started', created: 4, metadata: { capgo_trial_plan: 'true' } },
      { id: 'sub_sched_trial', status: 'not_started', created: 3, metadata: { capgo_trial_plan: 'true' } },
    ])
    expect((await findPendingTrialPlanSchedule(stripe, 'cus_1'))?.id).toBe('sub_sched_trial')
    expect(list).toHaveBeenCalledWith({ customer: 'cus_1', limit: 100 })
  })

  it('cancels duplicate pending schedules and keeps the oldest', async () => {
    const { stripe, cancel, list } = fakeStripe([
      { id: 'sub_sched_b', status: 'not_started', created: 2, metadata: { capgo_trial_plan: 'true' } },
      { id: 'sub_sched_a', status: 'not_started', created: 1, metadata: { capgo_trial_plan: 'true' } },
    ])
    await cancelDuplicateTrialPlanSchedules(context, stripe, 'cus_1')
    expect(list).toHaveBeenCalledWith({ customer: 'cus_1', limit: 100 })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledWith('sub_sched_b', {}, expect.anything())
  })

  it('cancels every pending trial plan when checkout creates another subscription', async () => {
    const { stripe, cancel, list } = fakeStripe([
      { id: 'sub_sched_trial', status: 'not_started', created: 1, metadata: { capgo_trial_plan: 'true' } },
      { id: 'sub_sched_dup', status: 'not_started', created: 2, metadata: { capgo_trial_plan: 'true' } },
    ])
    await cancelTrialPlanScheduleForSubscription(context, stripe, { id: 'sub_1', customer: 'cus_1', schedule: null, status: 'active' } as unknown as Stripe.Subscription)
    expect(list).toHaveBeenCalledWith({ customer: 'cus_1', limit: 100 })
    expect(cancel).toHaveBeenCalledWith('sub_sched_trial', {}, expect.anything())
    expect(cancel).toHaveBeenCalledWith('sub_sched_dup', {}, expect.anything())
  })

  it('keeps the schedule while the checkout subscription is still incomplete', async () => {
    const { stripe, cancel, list } = fakeStripe([{ id: 'sub_sched_trial', status: 'not_started', metadata: { capgo_trial_plan: 'true' } }])
    await cancelTrialPlanScheduleForSubscription(context, stripe, { id: 'sub_1', customer: 'cus_1', schedule: null, status: 'incomplete' } as unknown as Stripe.Subscription)
    expect(list).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('cancels the pending trial-end schedule once the plan was started now', async () => {
    const { stripe, cancel } = fakeStripe([{ id: 'sub_sched_trial', status: 'not_started', metadata: { capgo_trial_plan: 'true' } }])
    await cancelTrialPlanScheduleForSubscription(context, stripe, {
      id: 'sub_now',
      customer: 'cus_1',
      schedule: null,
      status: 'active',
      metadata: { capgo_trial_plan: 'true', capgo_trial_started_now: 'true' },
    } as unknown as Stripe.Subscription)
    expect(cancel).toHaveBeenCalledWith('sub_sched_trial', {}, expect.anything())
  })

  it('keeps the schedule for the subscription a trial plan schedule started', async () => {
    const { stripe, cancel, list } = fakeStripe([{ id: 'sub_sched_trial', status: 'not_started', metadata: { capgo_trial_plan: 'true' } }])
    await cancelTrialPlanScheduleForSubscription(context, stripe, {
      id: 'sub_trial',
      customer: 'cus_1',
      schedule: null,
      status: 'active',
      metadata: { capgo_trial_plan: 'true' },
    } as unknown as Stripe.Subscription)
    expect(list).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('keeps the schedule when the subscription is the one it started', async () => {
    const { stripe, cancel } = fakeStripe([{ id: 'sub_sched_trial', status: 'not_started', metadata: { capgo_trial_plan: 'true' } }])
    await cancelTrialPlanScheduleForSubscription(context, stripe, { id: 'sub_1', customer: 'cus_1', schedule: 'sub_sched_trial', status: 'active' } as unknown as Stripe.Subscription)
    expect(cancel).not.toHaveBeenCalled()
  })
})

describe('trial plan first invoice', () => {
  it.each(['ee', 'us'] as const)('serializes card trial collection with deletion on %s', async (account) => {
    const { stripe, finalizeInvoice, pay } = fakeInvoiceStripe({ id: 'in_1', status: 'draft', billing_reason: 'subscription_create' }, 'paid')
    const live = { ...trialSubscription, customer: 'cus_1', status: 'active', metadata: { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_ACCEPTED } } as Stripe.Subscription
    const retrieve = vi.mocked(stripe.subscriptions.retrieve)
    retrieve.mockResolvedValue(live as any)
    let exists = false
    adminRows.override = sql => sql.includes('trial_activation_receipts') || (exists && sql.includes('FOR KEY SHARE')) ? [{}] : []
    expect(await settleTrialPlanFirstInvoice(context, stripe, live, account)).toBe('orphan')
    expect(adminRows.transactions.at(-1)).toEqual(['trial_plan:cus_1', `billing-profile:${account}:cus_1`, expect.stringContaining('FOR KEY SHARE')])
    exists = true
    retrieve.mockResolvedValueOnce(live as any).mockResolvedValueOnce({ ...live, status: 'canceled' } as any)
    expect(await settleTrialPlanFirstInvoice(context, stripe, live, account)).toBe('unpaid')
    expect(finalizeInvoice).not.toHaveBeenCalled()
    expect(pay).not.toHaveBeenCalled()
    expect(await settleTrialPlanFirstInvoice(context, stripe, live, account)).toBe('first_paid')
    expect(pay).toHaveBeenCalledOnce()
  })

  it('charges the draft first invoice and converts once it is paid', async () => {
    const { stripe, finalizeInvoice, pay } = fakeInvoiceStripe({ id: 'in_1', status: 'draft', billing_reason: 'subscription_create' }, 'paid')
    expect(await settleTrialPlanFirstInvoice(context, stripe, trialSubscription, 'ee')).toBe('first_paid')
    expect(finalizeInvoice).toHaveBeenCalledWith('in_1')
    expect(pay).toHaveBeenCalledWith('in_1', { off_session: true })
  })

  it('does not convert while the first invoice is unpaid', async () => {
    const { stripe, release } = fakeInvoiceStripe({ id: 'in_1', status: 'draft', billing_reason: 'subscription_create' }, 'declined')
    expect(await settleTrialPlanFirstInvoice(context, stripe, trialSubscription, 'ee')).toBe('unpaid')
    expect(release).not.toHaveBeenCalled()
  })

  it('releases the schedule once paid so the subscription can be canceled normally', async () => {
    const { stripe, release } = fakeInvoiceStripe({ id: 'in_1', status: 'draft', billing_reason: 'subscription_create' }, 'paid')
    const scheduled = { ...trialSubscription, schedule: 'sub_sched_trial' } as unknown as Stripe.Subscription
    expect(await settleTrialPlanFirstInvoice(context, stripe, scheduled, 'ee')).toBe('first_paid')
    expect(release).toHaveBeenCalledWith('sub_sched_trial')
  })

  it('never charges the first invoice once the live subscription is canceled', async () => {
    const { stripe, finalizeInvoice, pay } = fakeInvoiceStripe({ id: 'in_1', status: 'open', billing_reason: 'subscription_create' }, 'paid', 'canceled')
    expect(await settleTrialPlanFirstInvoice(context, stripe, trialSubscription, 'ee')).toBe('unpaid')
    expect(finalizeInvoice).not.toHaveBeenCalled()
    expect(pay).not.toHaveBeenCalled()
  })

  it('leaves renewals to the normal subscription flow', async () => {
    const { stripe, pay } = fakeInvoiceStripe({ id: 'in_1', status: 'open', billing_reason: 'subscription_cycle' }, 'declined')
    expect(await settleTrialPlanFirstInvoice(context, stripe, trialSubscription, 'ee')).toBe('renewal')
    expect(pay).not.toHaveBeenCalled()
  })
})

describe('trial plan schedule release', () => {
  function stripeWithSchedule(metadata: Record<string, string>) {
    const release = vi.fn(async (id: string) => ({ id }))
    const stripe = {
      subscriptions: { retrieve: vi.fn(async (id: string) => ({ id, schedule: 'sub_sched_1' })) },
      subscriptionSchedules: { retrieve: vi.fn(async (id: string) => ({ id, status: 'active', metadata })), release },
    } as unknown as Stripe
    return { stripe, release }
  }

  it('releases the trial plan schedule before cancel or resume', async () => {
    const { stripe, release } = stripeWithSchedule({ capgo_trial_plan: 'true' })
    await releaseTrialPlanSchedule(context, stripe, 'sub_1')
    expect(release).toHaveBeenCalledWith('sub_sched_1')
  })

  it('leaves other schedules and their future phases alone', async () => {
    const { stripe, release } = stripeWithSchedule({})
    await releaseTrialPlanSchedule(context, stripe, 'sub_1')
    expect(release).not.toHaveBeenCalled()
  })

  it('treats a schedule released concurrently as done', async () => {
    let released = false
    const release = vi.fn(async () => {
      released = true
      throw new Error('schedule already released')
    })
    const stripe = {
      subscriptions: { retrieve: vi.fn(async (id: string) => ({ id, schedule: 'sub_sched_1' })) },
      subscriptionSchedules: {
        retrieve: vi.fn(async (id: string) => ({ id, status: released ? 'released' : 'active', metadata: { capgo_trial_plan: 'true' } })),
        release,
      },
    } as unknown as Stripe
    await expect(releaseTrialPlanSchedule(context, stripe, 'sub_1')).resolves.toBeUndefined()
    expect(release).toHaveBeenCalledWith('sub_sched_1')
  })

  it('still fails when the schedule is active after a failed release', async () => {
    const stripe = {
      subscriptions: { retrieve: vi.fn(async (id: string) => ({ id, schedule: 'sub_sched_1' })) },
      subscriptionSchedules: {
        retrieve: vi.fn(async (id: string) => ({ id, status: 'active', metadata: { capgo_trial_plan: 'true' } })),
        release: vi.fn(async () => {
          throw new Error('stripe down')
        }),
      },
    } as unknown as Stripe
    await expect(releaseTrialPlanSchedule(context, stripe, 'sub_1')).rejects.toThrow('stripe down')
  })
})

describe('never-paid trial plan', () => {
  function stripeWithInvoice(invoice: Partial<Stripe.Invoice>) {
    return { invoices: { retrieve: vi.fn(async () => invoice) } } as unknown as Stripe
  }

  it('flags a trial plan whose first invoice was never paid', async () => {
    expect(await isTrialPlanFirstInvoiceUnpaid(stripeWithInvoice({ billing_reason: 'subscription_create', status: 'uncollectible' }), trialSubscription)).toBe(true)
  })

  it('does not flag a paid first invoice, a renewal, or another subscription', async () => {
    expect(await isTrialPlanFirstInvoiceUnpaid(stripeWithInvoice({ billing_reason: 'subscription_create', status: 'paid' }), trialSubscription)).toBe(false)
    expect(await isTrialPlanFirstInvoiceUnpaid(stripeWithInvoice({ billing_reason: 'subscription_cycle', status: 'open' }), trialSubscription)).toBe(false)
    const other = { id: 'sub_2', latest_invoice: 'in_2', metadata: {} } as unknown as Stripe.Subscription
    expect(await isTrialPlanFirstInvoiceUnpaid(stripeWithInvoice({ billing_reason: 'subscription_create', status: 'open' }), other)).toBe(false)
  })
})

describe('pending schedule pagination', () => {
  it('reads every page before reporting pending schedules', async () => {
    const list = vi.fn(async (params: Stripe.SubscriptionScheduleListParams) => params.starting_after
      ? { data: [{ id: 'sub_sched_late', status: 'not_started', created: 1, metadata: { capgo_trial_plan: 'true' } }], has_more: false }
      : { data: [{ id: 'sub_sched_other', status: 'released', created: 2, metadata: {} }], has_more: true })
    const cancel = vi.fn(async (id: string) => ({ id }))
    const stripe = { subscriptionSchedules: { list, cancel } } as unknown as Stripe
    expect((await findPendingTrialPlanSchedule(stripe, 'cus_1'))?.id).toBe('sub_sched_late')
    expect(list).toHaveBeenNthCalledWith(2, { customer: 'cus_1', limit: 100, starting_after: 'sub_sched_other' })
  })
})

describe('cancel trial plan', () => {
  it('waits for the recovery lock before inspecting or canceling a schedule', async () => {
    const { checkoutPgClient } = await import('../supabase/functions/_backend/utils/pg.ts')
    const acquired = Promise.withResolvers<void>()
    const waiting = Promise.withResolvers<void>()
    const query = vi.fn(async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes('pg_advisory_xact_lock')) {
        expect(params).toEqual(['trial_plan:cus_1'])
        waiting.resolve()
        await acquired.promise
        return { rows: [{ pg_advisory_xact_lock: '' }] }
      }
      if (sql.startsWith('SELECT 1'))
        return { rows: [{ ok: 1 }] }
      return { rows: [] }
    })
    vi.mocked(checkoutPgClient).mockResolvedValueOnce(mockPgClient(query) as any)
    const { stripe, cancel, list } = fakeStripe([{ id: 'pending', status: 'not_started', created: 1, metadata: { capgo_trial_plan: 'true' }, phases: [] }])
    const pending = cancelTrialPlan(context, { customerId: 'cus_1', stripe } as any, ORG_ID)
    await waiting.promise
    expect(list).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    acquired.resolve()
    await pending
    expect(cancel).toHaveBeenCalledOnce()
    expect(query).toHaveBeenLastCalledWith('COMMIT', undefined)
  })


  it('cancels the schedule even when price enrichment fails', async () => {
    const schedule = {
      id: 'sub_sched_trial',
      status: 'not_started',
      created: 1,
      metadata: { capgo_trial_plan: 'true' },
      phases: [{ start_date: 1_735_689_600, items: [{ price: 'price_1' }] }],
    }
    const cancel = vi.fn(async (id: string) => ({ id }))
    const list = vi.fn(async () => ({ data: [schedule], has_more: false }))
    const retrieve = vi.fn(async () => {
      throw new Error('stripe price unavailable')
    })
    const stripe = {
      subscriptionSchedules: { list, cancel },
      prices: { retrieve },
    } as unknown as Stripe
    const ctx = { stripe, customerId: 'cus_1' } as any
    const result = await cancelTrialPlan(context, ctx, ORG_ID)
    expect(cancel).toHaveBeenCalledWith('sub_sched_trial', {}, expect.anything())
    expect(retrieve).toHaveBeenCalled()
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(retrieve.mock.invocationCallOrder[0])
    expect(result).toEqual({
      planName: '',
      productId: '',
      amount: 0,
      currency: 'usd',
      interval: 'month',
      startsAt: '2025-01-01T00:00:00.000Z',
      scheduled: false,
    })
  })
})

describe('schedulable trial plans', () => {
  it('schedules the regional price the visitor qualifies for, else the full price', () => {
    const plan = { stripe_id: 'prod_solo', price_m_id: 'price_solo_m', price_y_id: 'price_solo_y', regional_price_ids: { p50: { price_m_id: 'price_solo_m_p50' } } }
    expect(getTrialPlanPriceId(plan, 'ee', 'p50')).toBe('price_solo_m_p50')
    expect(getTrialPlanPriceId(plan, 'ee', 'p70')).toBe('price_solo_m')
    expect(getTrialPlanPriceId({ ...plan, regional_price_ids: {} }, 'ee', 'p50')).toBe('price_solo_m')
  })

  it('charges the trial a regional price only in its region\'s currency, or USD where Stripe lacks it', async () => {
    const plans = [{ regional_price_ids: { p50: { price_m_id: 'price_solo_m_p50' }, p70: { price_m_id: 'price_solo_m_p70' } } }]
    adminRows.override = (text) => {
      expect(text).toContain('FROM public.plans WHERE name = ANY')
      return plans.map(row => ({ row }))
    }
    const tierFor = (country: string, currency: string | null) => {
      const stripe = {
        subscriptions: { list: async () => ({ data: [] }) },
        paymentMethods: { list: async () => ({ data: [] }) },
        customers: { retrieve: vi.fn(async () => ({ id: 'cus_1', currency, address: null, invoice_settings: { default_payment_method: null } })) },
        prices: { retrieve: vi.fn(async (id: string) => ({ id, currency_options: { usd: {}, eur: {}, inr: {} } })) },
      } as unknown as Stripe
      const c = { get: () => 'request-id', req: { raw: { cf: { country } }, header: () => undefined } } as any
      return getTrialPriceTier(c, { stripe, customerId: 'cus_1', billingAccount: 'ee' } as any)
    }
    try {
      // No currency pinned yet: the schedule bills USD.
      await expect(tierFor('RE', null)).resolves.toBe('p100')
      await expect(tierFor('RE', 'eur')).resolves.toBe('p70')
      await expect(tierFor('FR', 'eur')).resolves.toBe('p100')
      await expect(tierFor('IN', 'usd')).resolves.toBe('p100')
      // Stripe does not sell GHS: USD keeps the discount.
      await expect(tierFor('GH', null)).resolves.toBe('p50')
      await expect(tierFor('GH', 'eur')).resolves.toBe('p100')
    }
    finally {
      adminRows.override = null
    }
  })

  it('exposes Solo, Maker and Team for the plan picker', async () => {
    const { SCHEDULABLE_TRIAL_PLAN_NAMES } = await import('../supabase/functions/_backend/utils/stripe_trial_plan.ts')
    expect([...SCHEDULABLE_TRIAL_PLAN_NAMES]).toEqual(['Solo', 'Maker', 'Team'])
  })
})

describe('start trial plan now', () => {
  const input = {
    customerId: 'cus_1',
    orgId: 'org_1',
    priceId: 'price_solo',
    paymentMethodId: 'pm_1',
    automaticTax: true,
    metadata: { affonso_referral: 'ref_example' },
  }

  it('passes the selected billing currency to Stripe when starting a trial plan', async () => {
    const create = vi.fn(async (_params: Stripe.SubscriptionCreateParams, _options?: Stripe.RequestOptions) => ({ id: 'sub_now', created: 1 }))
    const stripe = { subscriptions: { create, list: vi.fn(async () => ({ data: [] })) } } as unknown as Stripe
    await createStartNowSubscription(stripe, { ...input, currency: 'eur' })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ currency: 'eur', items: [{ price: 'price_solo', quantity: 1 }] }), expect.anything())
  })

  it('charges the first invoice now and marks the subscription as a trial plan started now', async () => {
    const create = vi.fn(async (_params: Stripe.SubscriptionCreateParams, _options?: Stripe.RequestOptions) => ({ id: 'sub_now', created: 1 }))
    const stripe = { subscriptions: { create, list: vi.fn(async () => ({ data: [] })) } } as unknown as Stripe
    await createStartNowSubscription(stripe, input)
    expect(create).toHaveBeenCalledWith({
      customer: 'cus_1',
      items: [{ price: 'price_solo', quantity: 1 }],
      default_payment_method: 'pm_1',
      collection_method: 'charge_automatically',
      payment_behavior: 'error_if_incomplete',
      automatic_tax: { enabled: true },
      metadata: { affonso_referral: 'ref_example', org_id: 'org_1', capgo_trial_plan: 'true', capgo_trial_started_now: 'true' },
    }, expect.objectContaining({ timeout: 10000, maxNetworkRetries: 1 }))
  })

  it('returns the started-now subscription instead of charging again', async () => {
    const live = { id: 'sub_now', status: 'active', metadata: { capgo_trial_plan: 'true', capgo_trial_started_now: 'true' } }
    const create = vi.fn()
    const list = vi.fn(async () => ({ data: [{ id: 'sub_old', status: 'canceled', metadata: {} }, live] }))
    const stripe = { subscriptions: { create, list } } as unknown as Stripe
    await expect(createStartNowSubscription(stripe, { ...input, paymentMethodId: 'pm_other' })).resolves.toEqual({ subscription: live, reused: true })
    expect(list).toHaveBeenCalledWith({ customer: 'cus_1', status: 'all', limit: 100 })
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses to start now when another subscription is live', async () => {
    const create = vi.fn()
    const list = vi.fn(async () => ({ data: [{ id: 'sub_checkout', status: 'past_due', metadata: {} }] }))
    const stripe = { subscriptions: { create, list } } as unknown as Stripe
    await expect(createStartNowSubscription(stripe, input)).rejects.toMatchObject({ cause: { error: 'trial_plan_already_subscribed' } })
    expect(create).not.toHaveBeenCalled()
  })

  it('lets a declined card be retried instead of replaying the decline', async () => {
    const create = vi.fn(async (_params: Stripe.SubscriptionCreateParams, _options?: Stripe.RequestOptions) => ({ id: 'sub_now', created: 1 }))
    const stripe = { subscriptions: { create, list: vi.fn(async () => ({ data: [] })) } } as unknown as Stripe
    await createStartNowSubscription(stripe, input)
    expect(create.mock.calls[0][1]).not.toHaveProperty('idempotencyKey')
  })

  it('reports a declined card without leaving a subscription behind', async () => {
    const create = vi.fn(async () => {
      throw Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError', statusCode: 402, code: 'card_declined' })
    })
    const stripe = { subscriptions: { create, list: vi.fn(async () => ({ data: [] })) } } as unknown as Stripe
    await expect(createStartNowSubscription(stripe, input)).rejects.toMatchObject({
      status: 400,
      cause: { error: 'trial_plan_payment_failed', moreInfo: { code: 'card_declined' } },
    })
  })

  it('rethrows other Stripe failures', async () => {
    const create = vi.fn(async () => {
      throw Object.assign(new Error('rate limited'), { type: 'StripeRateLimitError', statusCode: 429 })
    })
    const stripe = { subscriptions: { create, list: vi.fn(async () => ({ data: [] })) } } as unknown as Stripe
    await expect(createStartNowSubscription(stripe, input)).rejects.toThrow('rate limited')
  })
})

describe('trial plan lock', () => {
  function fakeLockClient(failOn?: string) {
    const queries: string[] = []
    const query = vi.fn(async (text: string) => {
      queries.push(text)
      if (failOn && text.startsWith(failOn))
        throw new Error('connection terminated')
      if (text.includes('pg_advisory'))
        return { rows: [{ pg_advisory_xact_lock: '' }] }
      if (text.startsWith('SELECT 1'))
        return { rows: [{ ok: 1 }] }
      return { rows: [] }
    })
    return { client: mockPgClient(query), query, queries }
  }

  it('locks per customer and keeps the transaction busy while Stripe is slow', async () => {
    vi.useFakeTimers()
    try {
      const { client, query, queries } = fakeLockClient()
      const run = vi.fn(() => new Promise<string>(resolve => setTimeout(() => resolve('sub_now'), 40_000)))
      const held = holdTrialPlanLock(context, client, 'cus_1', run, 5_000)
      await vi.advanceTimersByTimeAsync(40_000)
      await expect(held).resolves.toEqual({ result: 'sub_now', connectionLost: false })
      expect(query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), ['trial_plan:cus_1'])
      expect(queries.filter(text => text.startsWith('SELECT 1')).length).toBeGreaterThanOrEqual(7)
      expect(queries.at(-1)).toBe('COMMIT')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('returns the Stripe result when a heartbeat finds the connection lost', async () => {
    vi.useFakeTimers()
    try {
      const { client, queries } = fakeLockClient('SELECT 1')
      const run = vi.fn(() => new Promise<string>(resolve => setTimeout(() => resolve('sub_now'), 20_000)))
      const held = holdTrialPlanLock(context, client, 'cus_1', run, 5_000)
      await vi.advanceTimersByTimeAsync(20_000)
      await expect(held).resolves.toEqual({ result: 'sub_now', connectionLost: true })
      // The heartbeat stops after the first failure.
      expect(queries.filter(text => text.startsWith('SELECT 1'))).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('bounds the lock transaction with the idle timeout', async () => {
    const { client, queries } = fakeLockClient()
    await holdTrialPlanLock(context, client, 'cus_1', async () => 'sub_now')
    expect(queries[0]).toMatch(/^BEGIN READ WRITE; SET LOCAL statement_timeout = \d+; SET LOCAL idle_in_transaction_session_timeout = \d+$/)
  })

  it('returns the Stripe result when the connection drops before COMMIT', async () => {
    const { client } = fakeLockClient('COMMIT')
    await expect(holdTrialPlanLock(context, client, 'cus_1', async () => 'sub_now')).resolves.toEqual({ result: 'sub_now', connectionLost: true })
  })

  it('rolls back and rethrows when the guarded call fails', async () => {
    const { client, queries } = fakeLockClient()
    await expect(holdTrialPlanLock(context, client, 'cus_1', async () => {
      throw new Error('card_declined')
    })).rejects.toThrow('card_declined')
    expect(queries.at(-1)).toBe('ROLLBACK')
  })
})

describe('sync pending trial plan schedule with trial end', () => {
  const fixedNow = Date.parse('2026-10-21T12:00:00.000Z')
  const oldStartUnix = Math.floor(Date.parse('2026-10-30T00:00:00.000Z') / 1000)
  const newTrialAt = '2026-11-14T09:30:00.000Z'
  const newStartUnix = Math.floor(Date.parse('2026-11-14T00:00:00.000Z') / 1000)

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(fixedNow)
    adminRows.override = (text: string) => {
      if (text.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      return []
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    adminRows.override = null
  })

  function pendingSchedule(startUnix = oldStartUnix) {
    return {
      id: 'sub_sched_trial',
      status: 'not_started',
      created: 1,
      metadata: { capgo_trial_plan: 'true', org_id: ORG_ID },
      phases: [{ currency: 'eur', start_date: startUnix, items: [{ price: 'price_solo_m' }], metadata: { capgo_trial_plan: 'true', org_id: ORG_ID } }],
    } as unknown as Stripe.SubscriptionSchedule
  }

  it.each([false, true])('keeps ordinary renewals readable during extension sync and verifies card activation dates (activation: %s)', async (activation) => {
    const schedule = pendingSchedule()
    if (activation)
      schedule.metadata!.trial_activation_id = ATTEMPT_COMMITTED
    const { stripe } = fakeStripe([schedule])
    stripe.prices = { retrieve: async () => ({ product: 'prod_solo', currency: 'eur', unit_amount: 1400 }) } as unknown as Stripe['prices']
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    let trialAt = new Date(newStartUnix * 1000)
    adminRows.override = (sql) => {
      if (sql.includes('trial_activation_receipts'))
        return [{ attempt_id: ATTEMPT_COMMITTED, committed: true }]
      if (sql.includes('FROM public.orgs'))
        return [{ created_at: new Date(fixedNow).toISOString(), trial_at: trialAt, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      return []
    }
    const plan = await getTrialPlanSummary(context, ctx)
    expect(plan?.startsAt).toBe(new Date(oldStartUnix * 1000).toISOString())
    const lookup = () => isOrgRequiringCardForTrial(context, ctx, ORG_ID, plan)
    if (activation) {
      await expect(lookup()).rejects.toThrow('still being verified')
      trialAt = new Date(fixedNow)
      await expect(lookup()).rejects.toThrow('still being verified')
      trialAt = new Date(oldStartUnix * 1000)
    }
    await expect(lookup()).resolves.toBe(false)
  })

  it('moves the schedule start when the trial is extended after picking a plan', async () => {
    const update = vi.fn(async () => pendingSchedule(newStartUnix))
    const list = vi.fn(async () => ({ data: [pendingSchedule()], has_more: false }))
    const stripe = { subscriptionSchedules: { list, update } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('updated')
    expect(update).toHaveBeenCalledWith('sub_sched_trial', {
      phases: [{
        currency: 'eur',
        items: [{ price: 'price_solo_m', quantity: 1 }],
        start_date: newStartUnix,
        metadata: { capgo_trial_plan: 'true', org_id: ORG_ID },
      }],
    })
  })

  it('schedules at the extended trial end when the org picks a plan after an extension', () => {
    expect(getTrialPlanStartDate(newTrialAt)?.toISOString()).toBe('2026-11-14T00:00:00.000Z')
  })

  it('routes Stripe calls through the customer billing account', async () => {
    billingAccountMock.account = 'us'
    stripeClientMock.lastAccount = null
    const list = vi.fn(async () => ({ data: [], has_more: false }))
    stripeClientMock.stripe = { subscriptionSchedules: { list } } as unknown as Stripe
    await syncTrialPlanScheduleForCustomer(context, 'cus_us', newTrialAt)
    expect(stripeClientMock.lastAccount).toBe('us')
    billingAccountMock.account = 'ee'
    stripeClientMock.lastAccount = null
    await syncTrialPlanScheduleForCustomer(context, 'cus_ee', newTrialAt)
    expect(stripeClientMock.lastAccount).toBe('ee')
  })

  it('returns failed without throwing when Stripe rejects the schedule update', async () => {
    const list = vi.fn(async () => ({ data: [pendingSchedule()], has_more: false }))
    const update = vi.fn(async () => {
      throw new Error('stripe unavailable')
    })
    const stripe = { subscriptionSchedules: { list, update } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('failed')
    expect(update).toHaveBeenCalled()
  })

  it('leaves the schedule unchanged when the start already matches the trial end', async () => {
    const list = vi.fn(async () => ({ data: [pendingSchedule(newStartUnix)], has_more: false }))
    const update = vi.fn()
    const stripe = { subscriptionSchedules: { list, update } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('unchanged')
    expect(update).not.toHaveBeenCalled()
  })

  it.each([false, true])('repairs trial tags after activation without repeating confirmation (replacement: %s)', async (replace) => {
    vi.clearAllMocks()
    const schedule = pendingSchedule(newStartUnix)
    const { stripe } = fakeStripe([schedule])
    let currentPlan = 'Solo'
    const activation = { orgId: ORG_ID, scheduleId: 'sub_sched_trial', summary: { planName: 'Solo', amount: 1400, currency: 'eur' }, purgeAfter: undefined as unknown }
    const deleted = vi.fn()
    adminRows.override = (sql, params) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation, active_product: `prod_${currentPlan.toLowerCase()}` }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('FROM public.plans'))
        return [{ row: { name: currentPlan } }]
      if (sql.includes('jsonb_set'))
        return [{ customer_id: 'cus_1' }]
      if (sql.includes('SET activation = (activation -'))
        activation.purgeAfter = params?.[0]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        deleted()
      return []
    }
    const tags = new Set<string>()
    const apply = async (_c: unknown, updates: { segments: string[], deleteSegments: string[] }[]) => {
      updates[0]!.deleteSegments.forEach(tag => tags.delete(tag))
      updates[0]!.segments.forEach(tag => tags.add(tag))
      return true
    }
    effects.tags.mockImplementationOnce(apply).mockResolvedValueOnce(false).mockImplementationOnce(apply)
    const pending = Promise.withResolvers<void>()
    const provisioning = pending.promise.then(() => {
      if (!replace)
        tags.clear()
    })
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    expect(await sync()).toBe('unchanged')
    expect(tags.has('trial-card-on-file')).toBe(true)
    pending.resolve()
    await provisioning
    if (replace) {
      currentPlan = 'Maker'
      schedule.id = 'sched_replacement'
      expect(tags.has('trial-plan:Solo')).toBe(true)
    }
    else {
      expect(tags.size).toBe(0)
    }
    await vi.advanceTimersByTimeAsync(90_001)
    expect(await sync()).toBe('failed')
    expect(deleted).not.toHaveBeenCalled()
    expect(await sync()).toBe('unchanged')
    expect(tags).toEqual(new Set(['trial', `trial-plan:${currentPlan}`, 'trial-card-on-file']))
    expect(effects.event).toHaveBeenCalledOnce()
    expect(deleted).toHaveBeenCalledOnce()
  })

  it('purges late cache fills without replaying trial events after Start Now', async () => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe([])
    vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [{ status: 'active' }] } as any)
    const activation = { orgId: ORG_ID, scheduleId: 'old_schedule', summary: { planName: 'Maker' }, purgeAfter: undefined as unknown }
    const deleted = vi.fn()
    adminRows.override = (sql, params) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation, active_product: 'prod_maker' }]
      if (sql.includes('FROM public.apps'))
        return [{ app_id: 'com.example.demo' }]
      if (sql.includes('SET activation = (activation -'))
        activation.purgeAfter = params?.[0]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        deleted()
      return []
    }
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    expect(await sync()).toBe('no_schedule')
    expect(activation.purgeAfter).toBe(fixedNow + 90_000)
    expect(await sync()).toBe('no_schedule')
    expect(effects.plan).toHaveBeenCalledOnce()
    expect(deleted).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(90_001)
    expect(await sync()).toBe('no_schedule')
    expect(effects.plan).toHaveBeenCalledTimes(2)
    expect(deleted).toHaveBeenCalledOnce()
    expect(effects.tags).not.toHaveBeenCalled()
    expect(effects.event).not.toHaveBeenCalled()
  })

  it('allows cancellation during the purge and rechecks the schedule before delivery', async () => {
    vi.clearAllMocks()
    const schedules = [pendingSchedule(newStartUnix)]
    const { stripe, cancel } = fakeStripe(schedules)
    const started = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<boolean>()
    effects.plan.mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    adminRows.override = (sql) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'sub_sched_trial', summary: { planName: 'Solo' } } }]
      if (sql.includes('FROM public.apps'))
        return [{ app_id: 'com.example.demo' }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('jsonb_set'))
        return [{ customer_id: 'cus_1' }]
      return []
    }
    const { releasePgClient } = await import('../supabase/functions/_backend/utils/pg.ts')
    const sync = syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    await started.promise
    expect(releasePgClient).toHaveBeenCalledOnce()
    await cancelTrialPlan(context, { customerId: 'cus_1', stripe } as any, ORG_ID)
    expect(cancel).toHaveBeenCalledOnce()
    schedules.length = 0
    effects.event.mockClear()
    pending.resolve(true)
    await sync
    expect(effects.event).not.toHaveBeenCalled()
  })

  it('resumes a 301-app purge after the deadline and then confirms the trial', async () => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe([pendingSchedule(newStartUnix)])
    const ids = Array.from({ length: 301 }, (_, i) => String(i).padStart(3, '0'))
    let cursor = ''
    const acknowledged = vi.fn()
    adminRows.override = (sql, params) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { purgedThrough: cursor, orgId: ORG_ID, scheduleId: 'sub_sched_trial', summary: { planName: 'Solo', amount: 1400, currency: 'eur' } } }]
      if (sql.includes('FROM public.apps'))
        return ids.filter(id => id > String(params?.[1])).slice(0, 101).map(app_id => ({ app_id }))
      if (sql.includes("'{purgedThrough}'"))
        cursor = String(params?.[0])
      if (sql.includes('jsonb_set'))
        return [{ customer_id: 'cus_1' }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('SET activation = (activation -'))
        acknowledged()
      return []
    }
    const slow = (_c: unknown, _ids: string[], signal: AbortSignal) => new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(true), 600)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve(false)
      }, { once: true })
    })
    for (let i = 0; i < 5; i++)
      effects.plan.mockImplementationOnce(slow)
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    const first = sync()
    await vi.advanceTimersByTimeAsync(2100)
    expect(await first).toBe('failed')
    expect(cursor).toBe('299')
    expect(acknowledged).not.toHaveBeenCalled()
    expect(effects.event).not.toHaveBeenCalled()
    const retry = sync()
    await vi.advanceTimersByTimeAsync(700)
    expect(await retry).toBe('unchanged')
    expect(effects.plan.mock.calls.map(call => call[1][0])).toEqual(['000', '100', '200', '300', '300'])
    expect(effects.event).toHaveBeenCalledOnce()
    expect(acknowledged).toHaveBeenCalledOnce()
  })

  it.each(['plan', 'tags'] as const)('aborts a stalled %s request and releases recovery for cancellation', async (stage) => {
    vi.clearAllMocks()
    const { stripe, cancel } = fakeStripe([pendingSchedule(newStartUnix)])
    const acknowledged = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.apps'))
        return [{ app_id: 'com.example.demo' }]
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'sub_sched_trial', summary: { planName: 'Solo', amount: 1400, currency: 'eur' } } }]
      if (sql.includes('SET activation = (activation -'))
        acknowledged()
      return []
    }
    effects[stage].mockImplementationOnce((_c, _data, signal: AbortSignal) => new Promise<boolean>(resolve => {
      signal.addEventListener('abort', () => resolve(false), { once: true })
    }))
    const sync = syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    await vi.advanceTimersByTimeAsync(2100)
    expect(await sync).toBe('failed')
    expect(acknowledged).not.toHaveBeenCalled()
    await cancelTrialPlan(context, { customerId: 'cus_1', stripe } as any, ORG_ID)
    expect(cancel).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries the committed activation effects before acknowledging recovery', async () => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe([pendingSchedule(newStartUnix)])
    const acknowledged = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.apps'))
        return [{ app_id: 'com.example.demo' }]
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'sub_sched_trial', userId: USER_ID, summary: { planName: 'Solo', amount: 1400, currency: 'eur' } } }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('FROM public.users'))
        return [{ email: 'admin@example.com' }]
      if (sql.includes('jsonb_set'))
        return [{ customer_id: 'cus_1' }]
      if (sql.includes('SET activation = (activation -'))
        acknowledged()
      return []
    }
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    effects.plan.mockResolvedValueOnce(false)
    expect(await sync()).toBe('failed')
    expect(acknowledged).not.toHaveBeenCalled()
    effects.tags.mockResolvedValueOnce(false)
    expect(await sync()).toBe('failed')
    expect(acknowledged).not.toHaveBeenCalled()
    expect(effects.event).not.toHaveBeenCalled()
    expect(await sync()).toBe('unchanged')
    expect(effects.plan).toHaveBeenCalledWith(context, ['com.example.demo'], expect.any(AbortSignal))
    expect(effects.onPrem).toHaveBeenCalledWith(context, ['com.example.demo'], expect.any(AbortSignal))
    expect(effects.tags).toHaveBeenLastCalledWith(context, ['org@example.com', 'admin@example.com'].map(email => ({
      email, segments: ['trial-card-on-file', 'trial', 'trial-plan:Solo'], deleteSegments: [],
    })), expect.any(AbortSignal))
    expect(effects.event).toHaveBeenCalledTimes(2)
    expect(acknowledged).toHaveBeenCalledOnce()
    expect(acknowledged.mock.invocationCallOrder[0]).toBeGreaterThan(effects.event.mock.invocationCallOrder[1]!)
  })

  it.each([1, 2])('retries only rejected recipients after %i failed releases and a failed checkpoint', async (failures) => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe([pendingSchedule(newStartUnix)])
    const claimed = new Map<string, string>()
    const marker = vi.fn(async (_id: string, update: Stripe.SubscriptionScheduleUpdateParams) => {
      const schedule = (await stripe.subscriptionSchedules.list()).data[0]!
      Object.assign(schedule.metadata!, update.metadata)
    })
    stripe.subscriptionSchedules.update = marker as any
    let checkpoints = 0
    let releases = 0
    adminRows.override = (sql, params) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'sub_sched_trial', userId: USER_ID, summary: { planName: 'Solo', amount: 1400, currency: 'eur' } } }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('FROM public.users'))
        return [{ email: 'admin@example.com' }]
      if (sql.includes('jsonb_set')) {
        const isRelease = sql.includes('- input.recipient')
        expect(params?.[0]).toMatch(/^[a-f0-9]{64}$/)
        const recipient = String(params?.[0])
        if (isRelease) {
          expect(params?.slice(1, 3)).toEqual(['cus_1', 'sub_sched_trial'])
          if (++releases <= failures)
            throw new Error('claim release failed before commit')
          claimed.delete(recipient)
          return []
        }
        expect(params?.slice(2, 4)).toEqual(['cus_1', 'sub_sched_trial'])
        if (claimed.has(recipient) && claimed.get(recipient) !== params?.[4])
          return []
        claimed.set(recipient, String(params?.[1]))
        return [{ customer_id: 'cus_1' }]
      }
      if (sql.includes('SET activation = (activation -') && ++checkpoints === 1)
        throw new Error('checkpoint failed')
      return []
    }
    let rejected = false
    const deliver = async (_context: unknown, email: string) => {
      if (email === 'admin@example.com' && !rejected) {
        rejected = true
        return 'rejected'
      }
      return 'accepted'
    }
    effects.event.mockImplementationOnce(deliver).mockImplementationOnce(deliver).mockImplementationOnce(deliver)
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    expect(await sync()).toBe('failed')
    expect(claimed.size).toBe(failures)
    expect(marker).toHaveBeenCalledTimes(failures - 1)
    expect(checkpoints).toBe(0)
    expect(releases).toBe(2)
    expect(await sync()).toBe('failed')
    expect(claimed.size).toBe(2)
    expect(await sync()).toBe('unchanged')
    expect(checkpoints).toBe(2)
    expect(effects.event.mock.calls.map(call => call[1]).sort()).toEqual(['admin@example.com', 'admin@example.com', 'org@example.com'])
  })

  it('commits the recipient claim before sending and skips a replay after losing the response', async () => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe([pendingSchedule(newStartUnix)])
    let claimed = false
    let claimAttempts = 0
    adminRows.override = (sql) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'sub_sched_trial', summary: { planName: 'Solo', amount: 1400, currency: 'eur' } } }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('jsonb_set')) {
        if (++claimAttempts === 1)
          throw new Error('claim did not commit')
        if (claimed)
          return []
        claimed = true
        return [{ customer_id: 'cus_1' }]
      }
      return []
    }
    effects.event.mockImplementationOnce(async () => {
      expect(claimed).toBe(true)
      throw new Error('interrupted after provider acceptance')
    })
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    expect(await sync()).toBe('failed')
    expect(effects.event).not.toHaveBeenCalled()
    expect(await sync()).toBe('failed')
    expect(await sync()).toBe('unchanged')
    expect(effects.event).toHaveBeenCalledOnce()
  })

  it.each(['canceled', 'replaced'])('retries access purges after renewal was %s without replaying the original schedule', async (state) => {
    vi.clearAllMocks()
    const { stripe } = fakeStripe(state === 'canceled' ? [] : [pendingSchedule(newStartUnix)])
    const acknowledged = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.apps'))
        return [{ app_id: 'com.example.demo' }]
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: { orgId: ORG_ID, scheduleId: 'old_schedule', summary: { planName: 'Maker' } }, active_product: 'prod_solo' }]
      if (sql.includes('FROM public.plans'))
        return [{ row: { name: 'Solo' } }]
      if (sql.includes('SELECT management_email'))
        return [{ management_email: 'org@example.com' }]
      if (sql.includes('SET activation = (activation -'))
        acknowledged()
      return []
    }
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    effects.onPrem.mockResolvedValueOnce(false)
    expect(await sync()).toBe('failed')
    expect(acknowledged).not.toHaveBeenCalled()
    expect(await sync()).toBe(state === 'canceled' ? 'no_schedule' : 'unchanged')
    expect(effects.plan).toHaveBeenCalledTimes(2)
    expect(effects.onPrem).toHaveBeenCalledTimes(2)
    expect(effects.event).not.toHaveBeenCalled()
    expect(effects.tags).toHaveBeenCalledWith(context, [{ email: 'org@example.com', segments: ['trial', 'trial-plan:Solo'], deleteSegments: ['trial-plan:Maker'] }], expect.any(AbortSignal))
    expect(acknowledged).toHaveBeenCalledOnce()
  })

  it.each([0, 60000])('preserves a committed renewal when Stripe is still pending %i ms after the boundary', async (delay) => {
    vi.setSystemTime(newStartUnix * 1000 + delay)
    const schedule = pendingSchedule(newStartUnix)
    schedule.metadata!.trial_activation_id = ATTEMPT_COMMITTED
    const { stripe, cancel } = fakeStripe([schedule])
    const activation = { orgId: ORG_ID, scheduleId: schedule.id, purgeAfter: fixedNow, summary: { planName: 'Solo' } }
    const cleaned = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation }]
      if (sql.includes('trial_activation_receipts'))
        return [{ attempt_id: ATTEMPT_COMMITTED, committed: true }]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        cleaned()
      return []
    }
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('unchanged')
    expect(cancel).not.toHaveBeenCalled()
    expect(cleaned).toHaveBeenCalledOnce()
    stripe.prices = { retrieve: async () => ({ product: 'prod_solo', currency: 'eur', unit_amount: 1400 }) } as unknown as Stripe['prices']
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    adminRows.override = sql => sql.includes('trial_activation_receipts') ? [{ attempt_id: ATTEMPT_COMMITTED, committed: true }] : [{ created_at: new Date(fixedNow).toISOString(), trial_at: newTrialAt }]
    const plan = await getTrialPlanSummary(context, ctx)
    expect(plan?.scheduled).toBe(true)
    await expect(isOrgRequiringCardForTrial(context, ctx, ORG_ID, plan)).resolves.toBe(false)
    expect(hasActiveCardTrial(plan)).toBe(false)
  })

  it('cancels the pending schedule when stripe_info.trial_at is missing or past', async () => {
    const cancel = vi.fn(async (id: string) => ({ id }))
    const list = vi.fn(async () => ({ data: [pendingSchedule()], has_more: false }))
    const stripe = { subscriptionSchedules: { list, cancel } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    adminRows.override = (text: string) => {
      if (text.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: null } }]
      return []
    }
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('canceled')
    adminRows.override = (text: string) => {
      if (text.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: '2020-01-01T00:00:00.000Z' } }]
      return []
    }
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('canceled')
    expect(cancel).toHaveBeenCalledWith('sub_sched_trial', {}, expect.anything())
  })

  it('never promotes an older abandoned schedule over the confirmed renewal, even on a duplicate re-list', async () => {
    const abandoned = pendingSchedule()
    abandoned.metadata!.trial_activation_id = ATTEMPT_LOST
    const valid = { ...pendingSchedule(newStartUnix), id: 'renewal', created: 2 }
    valid.metadata!.trial_activation_id = ATTEMPT_COMMITTED
    const { stripe, cancel } = fakeStripe([abandoned, valid])
    adminRows.override = (sql) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT attempt_id, committed'))
        return [{ attempt_id: ATTEMPT_LOST, committed: false }, { attempt_id: ATTEMPT_COMMITTED, committed: true }]
      if (sql.includes('UPDATE public.trial_activation_receipts'))
        return [{ deleted_at: null, billing_account: 'ee' }]
      return []
    }
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('unchanged')
    await cancelDuplicateTrialPlanSchedules(context, stripe, 'cus_1')
    expect(cancel).toHaveBeenCalledExactlyOnceWith(abandoned.id, { invoice_now: false, prorate: false }, expect.anything())
  })

  it('rejects an orphan schedule even when an independent extension matches its date', async () => {
    const end = Math.ceil(Date.now() / 86400000 + 14) * 86400
    const schedule = pendingSchedule(end)
    schedule.metadata!.trial_activation_id = ATTEMPT_LOST
    const { stripe } = fakeStripe([schedule])
    adminRows.override = sql => sql.includes('trial_activation_receipts') ? [] : [{ trial_at: new Date(end * 1000) }]
    await expect(getTrialPlanSummary(context, { customerId: 'cus_1', stripe, billingAccount: 'ee', publishableKey: 'pk_test_1' })).rejects.toThrow('still being verified')
  })

  it.each(['charge.failed', 'payment_intent.payment_failed', 'invoice.payment_action_required', 'invoice.paid'])('gates %s before billing side effects', async (type) => {
    const { stripeEventTestUtils } = await import('../supabase/functions/_backend/triggers/stripe_event.ts')
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST }
    const invoice = { object: 'invoice', parent: { subscription_details: { subscription: 'sub_1', metadata } } }
    const { stripe, pay } = fakeInvoiceStripe(invoice as any, 'paid')
    stripeClientMock.stripe = stripe
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ customer: 'cus_1', metadata } as any)
    const event = { type, data: { object: type.startsWith('invoice.') ? invoice : { id: 'pi_1', payment_intent: 'pi_1' } } }
    const handle = () => stripeEventTestUtils.handleOrphanTrialEvent({ ...context, json: (body: unknown) => body } as any, event as any)
    adminRows.override = () => []
    await expect(handle()).rejects.toThrow('Trial activation outcome unavailable')
    const cancel = vi.fn(async () => ({ subscription: 'sub_1' }))
    const late = { ...pendingSchedule(), id: 'late', metadata, status: 'active', subscription: 'sub_1' }
    Object.assign(stripe.subscriptionSchedules, { list: async () => ({ data: [late, pendingSchedule()] }), cancel })
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ customer: 'cus_1', metadata, status: 'canceled' } as any)
    adminRows.override = sql => /NOT (?:t\.)?committed/.test(sql) ? [{}] : sql.includes('SELECT r.activation') ? [{ attempt_id: ATTEMPT_NEW }] : []
    await expect(handle()).resolves.toEqual({ status: 'ok' })
    expect(cancel).toHaveBeenCalledExactlyOnceWith('late', expect.anything(), expect.anything())
    expect(pay).not.toHaveBeenCalled()
    adminRows.override = sql => sql.includes('trial_activation_receipts') ? [{}] : []
    await expect(handle()).resolves.toBeNull()
  })

  it.each(['us', 'ee'] as const)('recovers a deleted committed trial on %s without reversing earlier invoices', async (account) => {
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_ACCEPTED }
    const { stripe } = fakeStripe([{ id: 'late', metadata, status: 'released', released_subscription: 'sub_old' }])
    const cancel = vi.fn(async () => ({}))
    const voidInvoice = vi.fn()
    let processing = true
    const list = vi.fn(async () => ({ data: [
      { id: 'prior', created: 99, status: 'open' },
      { id: 'boundary', created: 100, status: 'open' },
      { id: 'late', created: 101, status: 'open' },
      { id: 'same_second', created: 100, status: 'open', lines: { data: [{ period: { start: 101 } }] } },
      ...[99, 100, 101].map(paid_at => processing && paid_at === 101 ? { id: 'paid_101', created: 98, status: 'open' } : ({
        id: `paid_${paid_at}`, created: 98, status: 'paid', status_transitions: { paid_at }, amount_paid: 1400, currency: 'eur',
      })),
    ] }))
    Object.assign(stripe, {
      subscriptions: { retrieve: async () => ({ metadata, status: 'active' }), cancel },
      invoices: { list, voidInvoice },
      invoicePayments: { list: vi.fn(async ({ invoice, status }: { invoice: string, status?: string }) => ({
        data: status === 'paid'
          ? [{ amount_paid: 1400, payment: { payment_intent: 'pi_late' } }]
          : [{ status: 'open', payment: { payment_intent: { status: invoice === 'paid_101' ? 'processing' : 'requires_payment_method' } } }],
      })) },
      paymentIntents: { retrieve: async () => ({ latest_charge: { id: 'ch_late', amount: 1400, amount_refunded: 0, currency: 'eur' } }) },
      refunds: { list: async () => ({ data: [] }), create: vi.fn(async () => ({ status: 'succeeded' })) },
    })
    stripeClientMock.stripe = stripe
    let acknowledged = false
    adminRows.override = (sql) => {
      if (sql.includes('trial_schedule_recovery') && sql.includes('billing_account'))
        return [{ billing_account: account }]
      if (sql.includes('SELECT attempt_id') && sql.includes('FROM public.trial_activation_receipts'))
        return [{ attempt_id: ATTEMPT_ACCEPTED }]
      if (sql.includes('UPDATE public.trial_activation_receipts')) {
        acknowledged = sql.includes('SET retry_at = NULL')
        return [{ deleted_at: new Date(100500).toISOString(), billing_account: account }]
      }
      return []
    }
    await expect(syncTrialPlanScheduleForCustomer(context, 'cus_1')).rejects.toThrow('awaiting settlement')
    expect(acknowledged).toBe(false)
    expect(stripe.refunds.create).not.toHaveBeenCalled()
    processing = false
    cancel.mockClear()
    voidInvoice.mockClear()
    await syncTrialPlanScheduleForCustomer(context, 'cus_1')
    expect(stripeClientMock.lastAccount).toBe(account)
    expect(cancel).toHaveBeenCalledOnce()
    expect(list).toHaveBeenCalledWith({ subscription: 'sub_old', limit: 100 }, expect.anything())
    expect(voidInvoice).toHaveBeenCalledTimes(2)
    expect(voidInvoice).toHaveBeenCalledWith('late', {}, expect.anything())
    expect(voidInvoice).toHaveBeenCalledWith('same_second', {}, expect.anything())
    expect(stripe.invoicePayments.list).toHaveBeenCalledWith(expect.objectContaining({ invoice: 'paid_101', status: 'paid' }), expect.anything())
    expect(stripe.refunds.create).toHaveBeenCalledOnce()
    expect(effects.logError).toHaveBeenCalledWith(expect.objectContaining({
      billingAccount: account, invoiceId: 'paid_100', paidAt: 100, message: expect.stringContaining('manual reconciliation'),
    }))
    expect(acknowledged).toBe(true)
  })

  it('retries a late abandoned subscription after webhook retries end, independently of newer attempts', async () => {
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST }
    const { stripe } = fakeStripe([{ id: 'late', metadata, status: 'released', released_subscription: 'sub_old' }])
    const cancel = vi.fn().mockRejectedValueOnce(new Error('outage')).mockResolvedValue({})
    Object.assign(stripe, {
      subscriptions: { retrieve: async () => ({ metadata, status: 'active' }), cancel },
      invoices: { list: async () => ({ data: [] }) },
    })
    stripeClientMock.stripe = stripe
    let retry = false
    billingAccountMock.account = 'ee'
    adminRows.override = (sql, params) => {
      if (sql.includes('trial_schedule_recovery') && sql.includes('billing_account'))
        return [{ billing_account: 'us' }]
      if (sql.includes('UPDATE public.trial_activation_receipts')) {
        expect(params).toEqual([ATTEMPT_LOST, 'cus_1'])
        retry = !sql.includes('SET retry_at = NULL')
        return [{ deleted_at: null, billing_account: 'us' }]
      }
      if (sql.includes('SELECT attempt_id') && sql.includes('FROM public.trial_activation_receipts'))
        return retry ? [{ attempt_id: ATTEMPT_LOST }] : []
      return []
    }
    const { reconcileOrphanTrial } = await import('../supabase/functions/_backend/utils/stripe_trial_plan.ts')
    await expect(reconcileOrphanTrial(context, stripe, { customer: 'cus_1', metadata })).rejects.toThrow('outage')
    expect(retry).toBe(true)
    expect(await syncTrialPlanScheduleForCustomer(context, 'cus_1')).toBe('no_schedule')
    expect(retry).toBe(false)
    expect(stripeClientMock.lastAccount).toBe('us')
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('reverses initial and renewal charges on a released orphan subscription', async () => {
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST }
    const { stripe } = fakeStripe([{ id: 'sched_1', metadata, status: 'released', released_subscription: 'sub_1' }])
    const create = vi.fn(async () => ({ status: 'succeeded' }))
    const invoices = ['subscription_create', 'subscription_cycle'].map((reason, index) => ({
      id: `in_${index}`, status: 'paid', billing_reason: reason, currency: 'eur', amount_paid: 1400,
    }))
    adminRows.override = sql => sql.includes('SELECT r.activation') ? [{ activation: null, attempt_id: ATTEMPT_LOST }] : []
    Object.assign(stripe, {
      subscriptions: { retrieve: async () => ({ metadata, status: 'canceled' }) },
      invoices: { list: async () => ({ data: invoices }) },
      invoicePayments: { list: async ({ invoice }: { invoice: string }) => ({ data: [{ amount_paid: 1400, payment: { payment_intent: `pi_${invoice}` } }] }) },
      paymentIntents: { retrieve: async (id: string) => ({ latest_charge: {
        id: `ch_${id}`, amount: 1400, currency: 'eur', amount_refunded: id === 'pi_in_1' ? 400 : 0,
      } }) },
      refunds: { create, list: async ({ charge }: { charge: string }) => ({
        data: charge === 'ch_pi_in_1'
          ? [{ status: 'succeeded', amount: 400 }]
          : [{ status: 'failed', amount: 1400, metadata: { orphan_trial_invoice: 'in_0' } }],
      }) },
    })
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('canceled')
    expect(create).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ charge: 'ch_pi_in_0', amount: 1400 }), expect.objectContaining({ idempotencyKey: 'orphan-trial-in_0-ch_pi_in_0-1400-1' }))
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ charge: 'ch_pi_in_1', amount: 1000 }), expect.objectContaining({
      idempotencyKey: 'orphan-trial-in_1-ch_pi_in_1-1000-0',
    }))
  })

  it('discovers a subscription during cancellation and verifies the orphan refund after a lost response', async () => {
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST }
    const deleted = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('SELECT r.activation'))
        return [{ activation: null, attempt_id: ATTEMPT_LOST }]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        deleted()
      return []
    }
    const charge = { id: 'ch_test', amount: 1400, currency: 'eur', refunded: false, amount_refunded: 0 }
    const create = vi.fn(async () => {
      throw new Error('response lost')
    })
    const orphan: Partial<Stripe.SubscriptionSchedule> = { id: 'sched_1', metadata, status: 'not_started', subscription: null }
    const snapshots = [orphan]
    const { stripe } = fakeStripe(snapshots)
    stripe.subscriptionSchedules.cancel = vi.fn(async () => {
      const canceled = { ...orphan, status: 'canceled' as const, subscription: 'sub_1' }
      snapshots[0] = canceled
      return canceled
    }) as any
    Object.assign(stripe, {
      subscriptions: { retrieve: async () => ({ metadata, status: 'canceled' }) },
      invoices: { list: async () => ({ data: [{ id: 'in_1', status: 'paid', billing_reason: 'subscription_create', currency: 'eur', amount_paid: 1400 }] }) },
      invoicePayments: { list: async () => ({ data: [{ amount_paid: 1400, payment: { payment_intent: 'pi_test' } }] }) },
      paymentIntents: { retrieve: async () => ({ latest_charge: charge }) },
      refunds: { create, list: vi.fn()
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValueOnce({ data: [{ status: 'pending', amount: 1400 }] })
        .mockResolvedValueOnce({ data: [{ status: 'succeeded', amount: 1400 }] }) },
    })
    const sync = () => syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')
    expect(await sync()).toBe('failed')
    expect(deleted).not.toHaveBeenCalled()
    expect(await sync()).toBe('failed')
    expect(deleted).not.toHaveBeenCalled()
    expect(await sync()).toBe('canceled')
    expect(deleted).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ charge: charge.id }), expect.objectContaining({ idempotencyKey: 'orphan-trial-in_1-ch_test-1400-0' }))
  })

  it.each(['active', 'released'] as const)('reconciles an uncommitted %s schedule before collecting its first invoice', async (status) => {
    const { stripe, finalizeInvoice, pay } = fakeInvoiceStripe({ id: 'in_1', status: 'draft', billing_reason: 'subscription_create' }, 'paid')
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST }
    const deleted = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('$3::text AS billing_account'))
        return [{}]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: null, attempt_id: ATTEMPT_LOST }]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        deleted()
      return []
    }
    const schedule = { id: 'orphan', status, metadata, subscription: status === 'active' ? 'sub_1' : null, released_subscription: status === 'released' ? 'sub_1' : null }
    stripe.subscriptionSchedules.list = vi.fn(async () => ({ data: [schedule] })) as any
    const cancelSchedule = vi.fn()
    const cancelSubscription = vi.fn()
    stripe.subscriptionSchedules.cancel = cancelSchedule
    stripe.subscriptions.cancel = cancelSubscription
    vi.mocked(stripe.subscriptions.retrieve)
      .mockResolvedValue({ id: 'sub_1', customer: 'cus_1', metadata, status: status === 'active' ? 'canceled' : 'active' } as any)
    const cancel = status === 'active' ? cancelSchedule : cancelSubscription
    cancel.mockRejectedValueOnce(new Error('Stripe unavailable')).mockResolvedValue({})
    const { stripeEventTestUtils } = await import('../supabase/functions/_backend/triggers/stripe_event.ts')
    stripeClientMock.stripe = stripe
    const webhook = (type: string) => stripeEventTestUtils.handleOrphanTrialEvent(
      { ...context, json: (body: unknown) => body } as any,
      { type, data: { object: { ...trialSubscription, metadata, customer: 'cus_1' } } } as any,
    )
    await expect(webhook('customer.subscription.created')).rejects.toThrow('Uncommitted trial cancellation failed')
    expect(deleted).not.toHaveBeenCalled()
    await expect(webhook('customer.subscription.updated')).resolves.toEqual({ status: 'ok' })
    adminRows.override = sql => /NOT (?:t\.)?committed/.test(sql) ? [{}] : []
    Object.assign(schedule, { status: 'canceled' })
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({ id: 'sub_1', customer: 'cus_1', metadata, status: 'canceled' } as any)
    await expect(webhook('customer.subscription.deleted')).resolves.toEqual({ status: 'ok' })
    expect(await settleTrialPlanFirstInvoice(context, stripe, trialSubscription, 'ee')).toBe('orphan')
    expect(finalizeInvoice).not.toHaveBeenCalled()
    expect(pay).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledWith(status === 'active' ? 'orphan' : 'sub_1', { invoice_now: false, prorate: false }, expect.anything())
    expect(deleted).toHaveBeenCalledOnce()
    adminRows.override = sql => sql.includes('trial_activation_receipts') ? [{}] : []
    await expect(webhook('customer.subscription.created')).resolves.toBeNull()
  })

  it.each([false, true])('cancels a lost create after an independent trial extension (separate renewal %s)', async (separate) => {
    const orphan = pendingSchedule()
    orphan.metadata!.trial_activation_id = ATTEMPT_LOST
    const renewal = { ...pendingSchedule(newStartUnix), id: 'separate' }
    const cancel = vi.fn().mockResolvedValue({})
    const update = vi.fn()
    const list = vi.fn().mockResolvedValueOnce({ data: separate ? [orphan, renewal] : [orphan] }).mockResolvedValue({ data: [renewal] })
    const stripe = { subscriptionSchedules: { list, cancel, update } } as unknown as Stripe
    adminRows.override = (sql) => {
      if (sql.includes('SELECT trial_at FROM public.stripe_info'))
        return [{ row: { trial_at: newTrialAt } }]
      if (sql.includes('SELECT r.activation'))
        return [{ activation: null, attempt_id: ATTEMPT_LOST }]
      return []
    }
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe(separate ? 'unchanged' : 'canceled')
    expect(cancel).toHaveBeenCalledExactlyOnceWith(orphan.id, { invoice_now: false, prorate: false }, expect.anything())
    expect(update).not.toHaveBeenCalled()
  })

  it('retains early empty results and cancels a schedule that appears after a timed-out create', async () => {
    vi.clearAllMocks()
    let recoveryPending = true
    adminRows.override = (sql, params) => {
      if (sql.includes('SELECT r.activation'))
        return [{ activation: null, attempt_id: ATTEMPT_LOST }]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery')) {
        expect(sql).toContain('verify_empty_after <= pg_catalog.now()')
        if (!params?.[2])
          recoveryPending = false
      }
      return []
    }
    const list = vi.fn().mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [{ ...pendingSchedule(), metadata: { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST } }] })
    const cancel = vi.fn().mockResolvedValue({})
    const stripe = { subscriptionSchedules: { list, cancel } } as unknown as Stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('no_schedule')
    expect(recoveryPending).toBe(true)
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('canceled')
    expect(cancel).toHaveBeenCalledWith('sub_sched_trial', { invoice_now: false, prorate: false }, expect.anything())
    expect(recoveryPending).toBe(false)
    expect(effects.plan).not.toHaveBeenCalled()
    expect(effects.onPrem).not.toHaveBeenCalled()
    expect(effects.tags).not.toHaveBeenCalled()
    expect(effects.event).not.toHaveBeenCalled()
  })

  it('retains recovery across failed cancellations until a later sync succeeds', async () => {
    const acknowledged = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('SELECT r.activation'))
        return [{ activation: null, attempt_id: ATTEMPT_LOST }]
      if (sql.includes('DELETE FROM public.trial_schedule_recovery'))
        acknowledged()
      return []
    }
    const cancel = vi.fn().mockRejectedValueOnce(new Error('Stripe unavailable')).mockResolvedValue({})
    const stripe = { subscriptionSchedules: { list: async () => ({ data: [{ ...pendingSchedule(), metadata: { capgo_trial_plan: 'true', trial_activation_id: ATTEMPT_LOST } }], has_more: false }), cancel } } as unknown as Stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('failed')
    expect(acknowledged).not.toHaveBeenCalled()
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('canceled')
    expect(acknowledged).toHaveBeenCalledOnce()
  })

  it('ignores a stale queue trialAt when stripe_info still has a future trial end', async () => {
    const update = vi.fn(async () => pendingSchedule(newStartUnix))
    const list = vi.fn(async () => ({ data: [pendingSchedule()], has_more: false }))
    const stripe = { subscriptionSchedules: { list, update } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    await syncTrialPlanScheduleForCustomer(context, 'cus_1', '2020-01-01T00:00:00.000Z')
    expect(update).toHaveBeenCalled()
  })

  it('cancels duplicate pending schedules when the start already matches the trial end', async () => {
    const duplicate = {
      ...pendingSchedule(newStartUnix),
      id: 'sub_sched_dup',
      created: 2,
    } as unknown as Stripe.SubscriptionSchedule
    const cancel = vi.fn(async (id: string) => ({ id }))
    const list = vi.fn(async () => ({ data: [pendingSchedule(newStartUnix), duplicate], has_more: false }))
    const update = vi.fn()
    const stripe = { subscriptionSchedules: { list, update, cancel } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('unchanged')
    expect(update).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledWith('sub_sched_dup', {}, expect.anything())
  })

  it('cancels duplicate pending schedules after moving the kept schedule', async () => {
    const duplicate = {
      ...pendingSchedule(),
      id: 'sub_sched_dup',
      created: 2,
    } as unknown as Stripe.SubscriptionSchedule
    const update = vi.fn(async () => pendingSchedule(newStartUnix))
    const cancel = vi.fn(async (id: string) => ({ id }))
    const list = vi.fn(async () => ({ data: [pendingSchedule(), duplicate], has_more: false }))
    const stripe = { subscriptionSchedules: { list, update, cancel } } as unknown as Stripe
    stripeClientMock.stripe = stripe
    expect(await syncPendingTrialPlanScheduleWithTrialAt(context, stripe, 'cus_1')).toBe('updated')
    expect(update).toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledWith('sub_sched_dup', {}, expect.anything())
    expect(cancel).not.toHaveBeenCalledWith('sub_sched_trial')
  })
})

describe('startTrialWithCard (card-required 14-day trial)', () => {
  const planRow = {
    name: 'Maker',
    stripe_id: 'prod_maker',
    stripe_id_us: 'prod_maker_us',
    price_m_id_us: 'price_maker_us_m',
    price_m_id: 'price_maker_m',
    price_y_id: 'price_maker_y',
    regional_price_ids: null,
  }
  const now = new Date().toISOString()

  function cardTrialContext() {
    const reqCtx = {
      get: (key: string) => (key === 'requestId' ? 'req-1' : key === 'auth' ? { userId: USER_ID } : undefined),
      req: { header: () => undefined },
    } as any
    return reqCtx
  }

  function cardTrialStripe(interval: 'month' | 'year', failOnScheduleCreate = false) {
    let createdSchedule: any = null
    const createSchedule = vi.fn(async (params: any) => {
      if (failOnScheduleCreate)
        throw new Error('stripe error')
      createdSchedule = {
        id: 'sub_sched_card_trial',
        status: 'not_started',
        created: Math.floor(Date.now() / 1000),
        metadata: params.metadata,
        phases: [{
          currency: params.phases[0].currency,
          start_date: params.start_date,
          items: [{ price: params.phases[0].items[0].price, quantity: 1 }],
          metadata: params.phases[0].metadata,
        }],
      }
      return createdSchedule
    })
    const cancelSchedule = vi.fn(async (id: string) => ({ id }))
    const listSchedules = vi.fn(async () => ({ data: createdSchedule ? [createdSchedule] : [], has_more: false }))
    const retrieveCustomer = vi.fn(async () => ({
      id: 'cus_1',
      deleted: false,
      currency: 'usd',
      address: { country: 'US' },
      invoice_settings: { default_payment_method: { id: 'pm_123', type: 'card', card: { country: 'US', exp_month: 12, exp_year: 2100 } } },
    }))
    const listPaymentMethods = vi.fn(async () => ({ data: [{ id: 'pm_123', type: 'card', card: { country: 'US', exp_month: 12, exp_year: 2100 } }] }))
    const retrievePrice = vi.fn(async (priceId: string) => ({
      id: priceId,
      product: 'prod_maker',
      currency: 'usd',
      unit_amount: priceId === 'price_maker_y' ? 39600 : 3900,
      recurring: { interval: priceId === 'price_maker_y' ? 'year' : 'month' },
      currency_options: {},
    }))
    const listSubscriptions = vi.fn(async () => ({ data: [] }))
    const stripe = {
      checkout: { sessions: { list: vi.fn(async () => ({ data: [] })), expire: vi.fn() } },
      customers: { retrieve: retrieveCustomer, update: vi.fn(async () => ({})) },
      paymentMethods: { list: listPaymentMethods },
      prices: { retrieve: retrievePrice },
      subscriptions: { list: listSubscriptions },
      subscriptionSchedules: { create: createSchedule, cancel: cancelSchedule, list: listSchedules },
    } as unknown as Stripe
    return { stripe, createSchedule, cancelSchedule }
  }

  afterEach(() => {
    adminRows.override = null
  })

  it('requires creator offer evidence when legacy provisioning ran two days late', async () => {
    const { stripe } = cardTrialStripe('month')
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    const row = { created_by: CREATOR_ID, created_at: '2026-01-01T00:00:00Z', trial_at: '2026-01-03T00:00:00Z', provisioned_at: '2026-01-03T00:00:02Z', paid_at: null, canceled_at: '2026-01-03T00:00:00Z', subscription_id: null, status: 'canceled' }
    adminRows.override = () => [row]
    const lookup = () => isOrgRequiringCardForTrial(cardTrialContext(), ctx, ORG_ID)
    const getUserById = vi.fn()
    vi.spyOn(await import('../supabase/functions/_backend/utils/gotrue_admin.ts'), 'gotrueAdmin').mockReturnValue({ getUserById } as any)
    try {
      getUserById.mockResolvedValueOnce({ data: { user: { app_metadata: { offer: 'direct' } } } })
      await expect(lookup()).resolves.toBe(true)
      getUserById.mockResolvedValueOnce({ data: { user: { app_metadata: {} } } })
      await expect(lookup()).resolves.toBe(false)
      getUserById.mockRejectedValueOnce(new Error('lookup unavailable'))
      await expect(lookup()).rejects.toThrow('lookup unavailable')
      row.canceled_at = '2026-01-04T00:00:00Z'
      await expect(lookup()).resolves.toBe(false)
      row.trial_at = row.canceled_at
      await expect(lookup()).resolves.toBe(false)
      expect(getUserById).toHaveBeenCalledTimes(3)
    }
    finally {
      vi.restoreAllMocks()
    }
  })

  it.each([0, 2])('blocks checkout until exactly one billing row is verified (found %i)', async (count) => {
    adminRows.override = () => Array.from({ length: count }, () => ({ trial_at: now }))
    for (const ctx of [null, { customerId: 'cus_1' }]) {
      await expect(isOrgRequiringCardForTrial(cardTrialContext(), ctx, ORG_ID)).rejects.toMatchObject({
        status: 503, cause: { error: 'trial_eligibility_unavailable' },
      })
    }
  })

  it('reads the current organization relationship after pending customer provisioning', async () => {
    adminRows.override = (sql, params) => {
      expect(sql).toContain('JOIN public.stripe_info s ON s.customer_id = o.customer_id')
      expect(params).toEqual([null, ORG_ID])
      return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
    }
    await expect(isOrgRequiringCardForTrial(cardTrialContext(), null, ORG_ID)).resolves.toBe(true)
  })

  it.each(['ee', 'us'] as const)('quotes a legacy attached card on %s without promoting it', async (billingAccount) => {
    const { stripe } = cardTrialStripe('month')
    const ctx = { customerId: 'cus_1', billingAccount, publishableKey: 'pk_test_1', stripe }
    const c = cardTrialContext()
    c.req.raw = { cf: { country: 'IN' } }
    const valid = { id: 'pm_legacy', type: 'card', card: { country: 'US', exp_month: 12, exp_year: 2100 } }
    const expired = { id: 'pm_old', type: 'card', card: { country: 'IN', exp_month: 12, exp_year: 2000 } }
    const customer = { id: 'cus_1', currency: 'inr', invoice_settings: {} }
    vi.mocked(stripe.customers.retrieve).mockResolvedValue(customer as any)
    vi.mocked(stripe.customers.update).mockImplementation(async () => {
      customer.invoice_settings = { default_payment_method: valid }
      return customer as any
    })
    vi.mocked(stripe.paymentMethods.list).mockResolvedValue({ data: [expired, valid] } as any)
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({ currency: 'inr', unit_amount: 2000 } as any)
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.plans'))
        return [{ row: { ...planRow, regional_price_ids: { p50: { price_m_id: 'discount', price_m_id_us: 'discount_us' } } } }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (sql.includes('wake_sync_trial_plan_schedule') || sql.includes('UPDATE public.stripe_info'))
        return [{ customer_id: 'cus_1' }]
      return []
    }
    const options = await listSchedulableTrialPlans(c, ctx, 'inr')
    expect(options).toMatchObject([{ amount: 2000 }])
    expect(stripe.prices.retrieve).toHaveBeenNthCalledWith(1, billingAccount === 'us' ? planRow.price_m_id_us : planRow.price_m_id, expect.anything())
    expect(stripe.customers.update).not.toHaveBeenCalled()
    const option = options[0]!
    await expect(startTrialWithCard(c, ctx, ORG_ID, {}, option.productId, 'month', option)).resolves.toMatchObject({ plan: { scheduled: true } })
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_1', { invoice_settings: { default_payment_method: 'pm_legacy' } }, expect.anything())
  })

  it.each(['ee', 'us'] as const)('quotes the effective billing address before activating a new %s card', async (billingAccount) => {
    const { stripe, createSchedule } = cardTrialStripe('month')
    const ctx = { customerId: 'cus_1', billingAccount, publishableKey: 'pk_test_1', stripe }
    const c = cardTrialContext()
    c.req.raw = { cf: { country: 'IN' } }
    vi.mocked(stripe.customers.retrieve).mockResolvedValue({
      id: 'cus_1', currency: 'inr', address: null,
      invoice_settings: { default_payment_method: {
        id: 'pm_new', type: 'card', card: { country: 'IN', exp_month: 12, exp_year: 2100 },
        billing_details: { address: { country: 'US' } },
      } },
    } as any)
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({ currency: 'inr', unit_amount: 2000 } as any)
    const regional = { p50: { price_m_id: 'discount', price_m_id_us: 'discount_us' } }
    adminRows.override = sql => sql.includes('FROM public.plans')
      ? [{ row: { ...planRow, regional_price_ids: regional } }]
      : [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
    await expect(getTrialPriceTier(c, ctx)).resolves.toBe('p100')
    const product = billingAccount === 'us' ? planRow.stripe_id_us : planRow.stripe_id
    await expect(startTrialWithCard(c, ctx, ORG_ID, {}, product, 'month', { currency: 'inr', amount: 1000 })).rejects.toThrow('latest price')
    expect(stripe.prices.retrieve).toHaveBeenCalledWith(billingAccount === 'us' ? planRow.price_m_id_us : planRow.price_m_id, expect.anything())
    expect(createSchedule).not.toHaveBeenCalled()
  })

  it.each(['bank', 'expired default', 'expired attached'])('rejects a %s method before scheduling or granting access', async (kind) => {
    const { stripe, createSchedule } = cardTrialStripe('month')
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    const expired = { id: 'pm_old', type: 'card', card: { exp_month: 12, exp_year: 2001 } }
    const method = kind === 'bank' ? { id: 'pm_bank', type: 'sepa_debit' } : expired
    vi.mocked(stripe.customers.retrieve).mockResolvedValue({
      id: 'cus_1', invoice_settings: { default_payment_method: kind === 'expired attached' ? null : method },
    } as any)
    vi.mocked(stripe.paymentMethods.list).mockResolvedValue({ data: kind === 'expired attached' ? [expired] : [] } as any)
    const queries = vi.fn()
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      queries(sql)
      return []
    }
    await expect(startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toThrow('Add a card')
    expect(createSchedule).not.toHaveBeenCalled()
    expect(stripe.customers.update).not.toHaveBeenCalled()
    expect(queries).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'))
    expect(queries).not.toHaveBeenCalledWith(expect.stringMatching(/INSERT|UPDATE|DELETE/i))
  })

  it('closes subscription checkouts only and refuses activation if a checkout won before its webhook', async () => {
    const { stripe, createSchedule } = cardTrialStripe('month')
    vi.mocked(stripe.checkout.sessions.list).mockResolvedValue({ data: [
      { id: 'cs_plan', mode: 'subscription' }, { id: 'cs_credit', mode: 'payment' },
    ] } as any)
    vi.mocked(stripe.checkout.sessions.expire).mockImplementation(async () => {
      vi.mocked(stripe.subscriptions.list).mockResolvedValue({ data: [{ status: 'active' }] } as any)
      return {} as any
    })
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      return []
    }
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    await expect(startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toThrow('already has a subscription')
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledExactlyOnceWith('cs_plan', {}, expect.anything())
    expect(createSchedule).not.toHaveBeenCalled()
  })

  it('leaves the reservation uncommitted if the billing lock drops during schedule creation', async () => {
    const { stripe, createSchedule } = cardTrialStripe('month')
    const writes = vi.fn()
    adminRows.override = (sql) => {
      if (sql.startsWith('SELECT 1') && createSchedule.mock.calls.length)
        throw new Error('billing lock lost')
      if (sql.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (sql.includes('INSERT INTO public.trial_schedule_recovery'))
        return [{}]
      if (sql.includes('UPDATE public.stripe_info') || sql.includes('DELETE FROM public.trial_schedule_recovery'))
        writes()
      return []
    }
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    await expect(startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toThrow('billing lock lost')
    expect(createSchedule).toHaveBeenCalledOnce()
    expect(writes).not.toHaveBeenCalled()
  })

  it('blocks a retry while an earlier Stripe create may still complete', async () => {
    const { stripe, createSchedule } = cardTrialStripe('month', true)
    let reserved = false
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (sql.includes('INSERT INTO public.trial_schedule_recovery')) {
        expect(sql).toContain('ON CONFLICT (customer_id) DO NOTHING')
        if (reserved)
          return []
        reserved = true
        return [{}]
      }
      return []
    }
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    const activate = () => startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })
    await expect(activate()).rejects.toThrow('stripe error')
    await expect(activate()).rejects.toThrow('still being verified')
    expect(createSchedule).toHaveBeenCalledOnce()
  })

  it('starts a 14-day card-required trial on yearly interval, updates trial_at, and schedules yearly charge', async () => {
    const reqCtx = cardTrialContext()
    const { stripe, createSchedule } = cardTrialStripe('year')
    let attemptId: unknown
    adminRows.transactions.length = 0
    let persistedTrialEnd: unknown
    adminRows.override = (text, params) => {
      if (text.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (text.includes('SELECT o.created_at, s.trial_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (text.includes('wake_sync_trial_plan_schedule')) {
        attemptId = params?.[1]
        return [{}]
      }
      if (text.includes('UPDATE public.stripe_info')) {
        expect(attemptId).toEqual(expect.any(String))
        expect(params?.[2]).toBe(attemptId)
        expect(createSchedule.mock.calls[0][0].metadata.trial_activation_id).toBe(attemptId)
        expect(createSchedule.mock.calls[0][0].phases[0].metadata.trial_activation_id).toBe(attemptId)
        persistedTrialEnd = params?.[4]
        expect(text).toContain('INSERT INTO public.trial_activation_receipts')
        expect(text).toContain('UPDATE public.trial_schedule_recovery')
        expect(JSON.parse(String(params?.[8]))).toMatchObject({
          orgId: ORG_ID,
          scheduleId: 'sub_sched_card_trial',
          summary: { startsAt: persistedTrialEnd, planName: 'Maker', interval: 'year' },
        })
        return [{ customer_id: 'cus_1' }]
      }
      return []
    }
    const billingCtx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    const result = await startTrialWithCard(reqCtx, billingCtx, ORG_ID, {}, 'prod_maker', 'year', { currency: 'usd', amount: 39600 })
    const activationTx = adminRows.transactions.find(queries => queries.some(sql => sql.includes('activated AS')))
    expect(activationTx?.slice(0, 2)).toEqual(['trial_plan:cus_1', 'billing-profile:ee:cus_1'])
    expect(activationTx?.some(sql => sql.includes('INSERT INTO public.trial_schedule_recovery'))).toBe(false)
    expect(persistedTrialEnd).toBe(result.trialEndsAt)
    expect(result.trialEndsAt).toMatch(/T00:00:00\.000Z$/)
    expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({
      start_date: Date.parse(result.trialEndsAt) / 1000,
      customer: 'cus_1',
      phases: [expect.objectContaining({
        items: [{ price: 'price_maker_y', quantity: 1 }],
      })],
    }), expect.anything())
    expect(result.plan.interval).toBe('year')
    expect(result.plan.amount).toBe(39600)
    expect(result.plan.scheduled).toBe(true)
    const daysAhead = (Date.parse(result.trialEndsAt) - Date.now()) / (24 * 60 * 60 * 1000)
    expect(daysAhead).toBeGreaterThanOrEqual(14 - 1 / 86400)
    expect(daysAhead).toBeLessThanOrEqual(15)
  })

  it('honors an unpinned EUR quote on Stripe US after the expiry job and rejects price drift', async () => {
    const { stripe, createSchedule } = cardTrialStripe('month')
    const ctx = { customerId: 'cus_1', billingAccount: 'us' as const, publishableKey: 'pk_test_1', stripe }
    const customer = await stripe.customers.retrieve('cus_1')
    vi.mocked(stripe.customers.retrieve).mockResolvedValue({ ...customer, currency: null } as any)
    const price = await stripe.prices.retrieve('price_maker_us_m')
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({ ...price, currency_options: { eur: { unit_amount: 3500 } } } as any)
    let recoveryQueued = false
    adminRows.override = (sql) => {
      if (sql.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (sql.includes('SELECT o.created_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: now, subscription_id: null, status: 'canceled' }]
      if (sql.includes('wake_sync_trial_plan_schedule')) {
        expect(createSchedule).not.toHaveBeenCalled()
        recoveryQueued = true
        return [{}]
      }
      if (sql.includes('UPDATE public.stripe_info'))
        return [{ customer_id: 'cus_1' }]
      return []
    }
    const activate = (amount: number) => startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker_us', 'month', { amount, currency: 'eur' })
    await expect(activate(2500)).rejects.toMatchObject({ status: 400 })
    expect(createSchedule).not.toHaveBeenCalled()
    await expect(activate(3500)).resolves.toMatchObject({ plan: { amount: 3500, currency: 'eur' } })
    expect(recoveryQueued).toBe(true)
    expect(createSchedule.mock.calls[0]?.[0].phases[0]).toMatchObject({ currency: 'eur', items: [{ price: 'price_maker_us_m', quantity: 1 }] })
  })

  it('rejects orgs that already had a trial or paid subscription', async () => {
    const reqCtx = cardTrialContext()
    const { stripe, createSchedule } = cardTrialStripe('month')
    const oldCreated = '2026-01-01T00:00:00.000Z'
    const fifteenDayTrial = '2026-01-16T00:00:00.000Z'
    adminRows.override = (text: string) => {
      if (text.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (text.includes('SELECT o.created_at, s.trial_at'))
        return [{ created_at: oldCreated, trial_at: fifteenDayTrial, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      return []
    }
    const billingCtx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    await expect(isOrgRequiringCardForTrial(reqCtx, billingCtx, ORG_ID)).resolves.toBe(false)
    await expect(startTrialWithCard(reqCtx, billingCtx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toMatchObject({ status: 400 })
    expect(createSchedule).not.toHaveBeenCalled()
  })

  it('leaves the schedule for reconciliation if the activation commit acknowledgement is lost', async () => {
    const { stripe, createSchedule, cancelSchedule } = cardTrialStripe('month')
    const writes: string[] = []
    adminRows.override = (text) => {
      if (text.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (text.includes('SELECT o.created_at, s.trial_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (text.includes('INSERT INTO public.trial_schedule_recovery')) {
        writes.push('recovery')
        return [{}]
      }
      if (text.includes('UPDATE public.stripe_info')) {
        writes.push('activation')
        throw new Error('lost COMMIT acknowledgement')
      }
      return []
    }
    const ctx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    await expect(startTrialWithCard(cardTrialContext(), ctx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toThrow('lost COMMIT acknowledgement')
    expect(writes).toEqual(['recovery', 'activation'])
    expect(createSchedule).toHaveBeenCalledOnce()
    expect(cancelSchedule).not.toHaveBeenCalled()
  })

  it('rolls back the newly created Stripe schedule when the DB eligibility guard updates 0 rows', async () => {
    const reqCtx = cardTrialContext()
    const { stripe, cancelSchedule } = cardTrialStripe('month')
    adminRows.override = (text: string) => {
      if (text.includes('FROM public.plans'))
        return [{ row: planRow }]
      if (text.includes('SELECT o.created_at, s.trial_at'))
        return [{ created_at: now, trial_at: now, paid_at: null, canceled_at: null, subscription_id: null, status: null }]
      if (text.includes('wake_sync_trial_plan_schedule'))
        return [{}]
      if (text.includes('UPDATE public.stripe_info'))
        return []
      return []
    }
    const billingCtx = { customerId: 'cus_1', billingAccount: 'ee' as const, publishableKey: 'pk_test_1', stripe }
    await expect(startTrialWithCard(reqCtx, billingCtx, ORG_ID, {}, 'prod_maker', 'month', { currency: 'usd', amount: 3900 })).rejects.toMatchObject({ status: 400 })
    expect(cancelSchedule).toHaveBeenCalledWith('sub_sched_card_trial', {}, expect.anything())
  })
})
