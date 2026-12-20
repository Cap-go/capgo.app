import type { Context } from 'hono'
import type Stripe from 'stripe'
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyStripeInfoInvoicePayment,
  clearStripeInfoPastDueOnInvoicePayment,
  validateAndClearPastDueOnPaidInvoice,
} from '../supabase/functions/_backend/triggers/queries.generated.ts'
import { stripeEventTestUtils } from '../supabase/functions/_backend/triggers/stripe_event.ts'
import { closeClient, getPgClient, getPgExecutor } from '../supabase/functions/_backend/utils/pg.ts'
import { extractDataEvent } from '../supabase/functions/_backend/utils/stripe_event.ts'
import { cleanupPostgresClient, getSupabaseClient, POSTGRES_URL, TEST_EMAIL, USER_ID } from './test-utils.ts'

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

const {
  createdOrUpdated,
  resolveActiveSubscriptionStatus,
  shouldRecomputePlanStatusAfterStripeSubscriptionChange,
  shouldRefreshPlanStatusAfterStripeSubscriptionChange,
} = stripeEventTestUtils

const SOLO_PRODUCT_ID = 'prod_LQIregjtNduh4q'
const SOLO_MONTHLY_PRICE_ID = 'price_1LVvuZGH46eYKnWwuGKOf4DK'
const MAKER_PRODUCT_ID = 'prod_LQIs1Yucml9ChU'
const TEAM_PRODUCT_ID = 'prod_LQIugvJcPrxhda'
const MAKER_MONTHLY_PRICE_ID = 'price_1KjSGyGH46eYKnWwL4h14DsK'
const TEAM_MONTHLY_PRICE_ID = 'price_1KjSIUGH46eYKnWwWHvg8XYs'
const MAKER_BUILD_LIMIT = 7_200
const TEAM_BUILD_LIMIT = 36_000
const USAGE_OVER_MAKER_UNDER_TEAM = 8_000
const USAGE_OVER_SOLO = 4_800

const testRunId = randomUUID()
const ORG_ID = testRunId
const SUBSCRIPTION_ID = `sub_build_upgrade_${testRunId.slice(0, 8)}`
const STRIPE_CUSTOMER_ID = `cus_build_upgrade_${testRunId.slice(0, 8)}`
const APPNAME = `com.build.upgrade.${testRunId.slice(0, 8)}`

function resolveBackendDbUrl(): string {
  const raw = process.env.SUPABASE_DB_URL ?? POSTGRES_URL
  if (!raw.includes('tinbase-no-tcp'))
    return POSTGRES_URL
  const pidFile = resolve(process.cwd(), '.tinbase', 'pgdata', 'postmaster.pid')
  if (!existsSync(pidFile))
    throw new Error(`Tinbase Postgres socket not found (${pidFile} is missing)`)
  const socketDir = readFileSync(pidFile, 'utf8').split('\n')[4]?.trim()
  if (!socketDir)
    throw new Error(`Tinbase postmaster.pid has no socket directory: ${pidFile}`)
  return `postgresql://postgres@/postgres?host=${encodeURIComponent(socketDir)}`
}

const BACKEND_DB_URL = resolveBackendDbUrl()

function createBackendContext(
  stripeEventId: string,
  stripeEventType: Stripe.Event['type'] = 'customer.subscription.updated',
): Context {
  const variables = new Map<string, unknown>([
    ['requestId', 'build-time-exceeded-plan-upgrade'],
    ['stripeEvent', { id: stripeEventId, type: stripeEventType }],
  ])
  return {
    env: {
      SUPABASE_DB_URL: BACKEND_DB_URL,
      CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true',
    },
    get: (key: string) => variables.get(key),
    set: (key: string, value: unknown) => {
      variables.set(key, value)
    },
    req: { header: () => undefined, raw: { headers: new Headers() } },
    res: { headers: new Headers() },
  } as unknown as Context
}

function makeSubscriptionItem(priceId: string, productId: string) {
  return {
    current_period_end: Math.floor(Date.now() / 1000) + 15 * 24 * 60 * 60,
    current_period_start: Math.floor(Date.now() / 1000) - 15 * 24 * 60 * 60,
    plan: {
      id: priceId,
      interval: 'month',
      product: productId,
      usage_type: 'licensed',
    },
  }
}

function makeSubscriptionUpdatedEvent(
  currentPriceId: string,
  currentProductId: string,
  previousPriceId: string,
  previousProductId: string,
  stripeCustomerId: string,
  subscriptionId: string,
): Stripe.CustomerSubscriptionUpdatedEvent {
  return {
    data: {
      object: {
        customer: stripeCustomerId,
        id: subscriptionId,
        items: {
          data: [makeSubscriptionItem(currentPriceId, currentProductId)],
        },
        status: 'active',
      },
      previous_attributes: {
        items: {
          data: [makeSubscriptionItem(previousPriceId, previousProductId)],
        },
      },
    },
    type: 'customer.subscription.updated',
  } as Stripe.CustomerSubscriptionUpdatedEvent
}

async function invokeCreatedOrUpdated(
  currentPriceId: string,
  currentProductId: string,
  previousPriceId: string,
  previousProductId: string,
  orgId: string,
  stripeCustomerId: string,
  subscriptionId: string,
  stripeEventId = `evt_${randomUUID()}`,
) {
  const c = createBackendContext(stripeEventId)
  const stripeEvent = makeSubscriptionUpdatedEvent(
    currentPriceId,
    currentProductId,
    previousPriceId,
    previousProductId,
    stripeCustomerId,
    subscriptionId,
  )
  const stripeData = extractDataEvent(c, stripeEvent)
  expect(stripeData.data.customer_id).toBe(stripeCustomerId)
  expect(stripeData.data.subscription_id).toBe(subscriptionId)
  expect(shouldRecomputePlanStatusAfterStripeSubscriptionChange(stripeData)).toBe(true)
  const supabase = getSupabaseClient()
  const { data: org, error: orgError } = await supabase.from('orgs').select('*').eq('id', orgId).single()
  if (orgError)
    throw orgError
  const { data: currentStripeInfo, error: stripeInfoError } = await supabase
    .from('stripe_info')
    .select('*')
    .eq('customer_id', stripeCustomerId)
    .single()
  if (stripeInfoError)
    throw stripeInfoError
  const eventOccurredAtIso = new Date().toISOString()
  const originalStatus = stripeData.data.status
  if (originalStatus) {
    stripeData.data.status = resolveActiveSubscriptionStatus(
      originalStatus,
      currentStripeInfo,
      stripeData.data.subscription_id,
      'paid',
    )
  }
  await createdOrUpdated(c, stripeData, org!, currentStripeInfo, eventOccurredAtIso, originalStatus)
}

beforeAll(async () => {
  process.env.SUPABASE_DB_URL = BACKEND_DB_URL
  const supabase = getSupabaseClient()

  const { error: stripeError } = await supabase.from('stripe_info').insert({
    bandwidth_exceeded: false,
    build_time_exceeded: false,
    customer_id: STRIPE_CUSTOMER_ID,
    is_good_plan: true,
    mau_exceeded: false,
    plan_usage: 50,
    product_id: MAKER_PRODUCT_ID,
    status: 'succeeded' as const,
    storage_exceeded: false,
    subscription_anchor_end: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
    subscription_anchor_start: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
    subscription_id: SUBSCRIPTION_ID,
    trial_at: new Date(0).toISOString(),
  })
  if (stripeError)
    throw stripeError

  const { error: orgError } = await supabase.from('orgs').insert({
    created_by: USER_ID,
    customer_id: STRIPE_CUSTOMER_ID,
    id: ORG_ID,
    management_email: TEST_EMAIL,
    name: `Build upgrade org ${testRunId.slice(0, 8)}`,
  })
  if (orgError)
    throw orgError

  const { error: orgUserError } = await supabase.from('org_users').insert({
    org_id: ORG_ID,
    rbac_role_name: 'org_super_admin',
    user_id: USER_ID,
  })
  if (orgUserError)
    throw orgUserError

  const { error: appError } = await supabase.from('apps').insert({
    app_id: APPNAME,
    icon_url: 'https://example.com/icon.png',
    name: 'Build upgrade app',
    owner_org: ORG_ID,
  })
  if (appError)
    throw appError

  const { error: versionError } = await supabase.from('app_versions').insert({
    app_id: APPNAME,
    name: '1.0.0',
    owner_org: ORG_ID,
    user_id: USER_ID,
    storage_provider: 'r2-direct',
  })
  if (versionError)
    throw versionError
})

beforeEach(async () => {
  const supabase = getSupabaseClient()
  const today = new Date().toISOString().split('T')[0]

  await supabase.from('daily_build_time').delete().eq('app_id', APPNAME)
  await supabase.from('app_metrics_cache').delete().eq('org_id', ORG_ID)
  await supabase.from('processed_stripe_events').delete().eq('customer_id', STRIPE_CUSTOMER_ID)

  const { error: stripeError } = await supabase.from('stripe_info').update({
    bandwidth_exceeded: false,
    build_time_exceeded: true,
    is_good_plan: false,
    last_stripe_event_at: null,
    mau_exceeded: false,
    price_id: MAKER_MONTHLY_PRICE_ID,
    product_id: MAKER_PRODUCT_ID,
    storage_exceeded: false,
  }).eq('customer_id', STRIPE_CUSTOMER_ID)
  if (stripeError)
    throw stripeError

  const { error: buildTimeError } = await supabase.from('daily_build_time').insert({
    app_id: APPNAME,
    build_count: 3,
    build_time_unit: USAGE_OVER_MAKER_UNDER_TEAM,
    date: today,
  })
  if (buildTimeError)
    throw buildTimeError
})

afterAll(async () => {
  const supabase = getSupabaseClient()
  const errors: unknown[] = []
  const track = (error: unknown) => {
    if (error)
      errors.push(error)
  }
  track((await supabase.from('daily_build_time').delete().eq('app_id', APPNAME)).error)
  track((await supabase.from('app_versions').delete().eq('app_id', APPNAME)).error)
  track((await supabase.from('apps').delete().eq('app_id', APPNAME)).error)
  track((await supabase.from('org_users').delete().eq('org_id', ORG_ID)).error)
  track((await supabase.from('orgs').delete().eq('id', ORG_ID)).error)
  track((await supabase.from('stripe_info').delete().eq('customer_id', STRIPE_CUSTOMER_ID)).error)
  await cleanupPostgresClient()
  if (errors.length)
    throw new AggregateError(errors, 'build-time-exceeded-plan-upgrade teardown failed')
})

async function isBuildTimeAllowed(orgId: string) {
  const { data, error } = await getSupabaseClient().rpc('is_allowed_action_org_action', {
    actions: ['build_time'],
    orgid: orgId,
  })
  expect(error).toBeFalsy()
  return data
}

describe('build_time_exceeded after Stripe createdOrUpdated plan change', () => {
  it('clears build_time_exceeded when usage fits the upgraded plan', async () => {
    const supabase = getSupabaseClient()

    expect(USAGE_OVER_MAKER_UNDER_TEAM).toBeGreaterThan(MAKER_BUILD_LIMIT)
    expect(USAGE_OVER_MAKER_UNDER_TEAM).toBeLessThan(TEAM_BUILD_LIMIT)

    const { data: makerFitRows, error: makerFitError } = await supabase.rpc('get_plan_usage_and_fit', { orgid: ORG_ID })
    expect(makerFitError).toBeFalsy()
    expect(makerFitRows?.[0]?.is_good_plan).toBe(false)
    expect(await isBuildTimeAllowed(ORG_ID)).toBe(false)

    const { data: stuckFlags } = await supabase
      .from('stripe_info')
      .select('build_time_exceeded')
      .eq('customer_id', STRIPE_CUSTOMER_ID)
      .single()
    expect(stuckFlags?.build_time_exceeded).toBe(true)

    await invokeCreatedOrUpdated(
      TEAM_MONTHLY_PRICE_ID,
      TEAM_PRODUCT_ID,
      MAKER_MONTHLY_PRICE_ID,
      MAKER_PRODUCT_ID,
      ORG_ID,
      STRIPE_CUSTOMER_ID,
      SUBSCRIPTION_ID,
    )

    const { data: teamFitRows, error: teamFitError } = await supabase.rpc('get_plan_usage_and_fit', { orgid: ORG_ID })
    expect(teamFitError).toBeFalsy()
    expect(teamFitRows?.[0]?.is_good_plan).toBe(true)

    const { data: stripeInfo } = await supabase
      .from('stripe_info')
      .select('build_time_exceeded, is_good_plan, product_id')
      .eq('customer_id', STRIPE_CUSTOMER_ID)
      .single()
    expect(stripeInfo?.product_id).toBe(TEAM_PRODUCT_ID)
    expect(stripeInfo?.build_time_exceeded).toBe(false)
    expect(stripeInfo?.is_good_plan).toBe(true)
    expect(await isBuildTimeAllowed(ORG_ID)).toBe(true)
  })

  it('keeps build_time_exceeded when usage is still over the new plan', async () => {
    const supabase = getSupabaseClient()
    const today = new Date().toISOString().split('T')[0]

    await supabase.from('daily_build_time').update({ build_time_unit: 10_000 }).eq('app_id', APPNAME).eq('date', today)

    const { error: teamStateError } = await supabase.from('stripe_info').update({
      build_time_exceeded: false,
      is_good_plan: true,
      price_id: TEAM_MONTHLY_PRICE_ID,
      product_id: TEAM_PRODUCT_ID,
    }).eq('customer_id', STRIPE_CUSTOMER_ID)
    expect(teamStateError).toBeFalsy()

    await invokeCreatedOrUpdated(
      MAKER_MONTHLY_PRICE_ID,
      MAKER_PRODUCT_ID,
      TEAM_MONTHLY_PRICE_ID,
      TEAM_PRODUCT_ID,
      ORG_ID,
      STRIPE_CUSTOMER_ID,
      SUBSCRIPTION_ID,
    )

    const { data: stripeInfo } = await supabase
      .from('stripe_info')
      .select('build_time_exceeded, is_good_plan, product_id')
      .eq('customer_id', STRIPE_CUSTOMER_ID)
      .single()
    expect(stripeInfo?.product_id).toBe(MAKER_PRODUCT_ID)
    expect(stripeInfo?.build_time_exceeded).toBe(true)
    expect(stripeInfo?.is_good_plan).toBe(false)
    expect(await isBuildTimeAllowed(ORG_ID)).toBe(false)
  })
})

const builderRunId = randomUUID()
const BUILDER_ORG_ID = builderRunId
const BUILDER_STRIPE_CUSTOMER_ID = `cus_build_builder_${builderRunId.slice(0, 8)}`
const BUILDER_SUBSCRIPTION_ID = `sub_build_builder_${builderRunId.slice(0, 8)}`
const BUILDER_APPNAME = `com.build.builder.${builderRunId.slice(0, 8)}`

describe('build_time_exceeded after Stripe createdOrUpdated (builder-only org)', () => {
  beforeAll(async () => {
    const supabase = getSupabaseClient()

    const { error: stripeError } = await supabase.from('stripe_info').insert({
      bandwidth_exceeded: false,
      build_time_exceeded: false,
      customer_id: BUILDER_STRIPE_CUSTOMER_ID,
      is_good_plan: true,
      mau_exceeded: false,
      plan_usage: 50,
      price_id: MAKER_MONTHLY_PRICE_ID,
      product_id: MAKER_PRODUCT_ID,
      status: 'succeeded' as const,
      storage_exceeded: false,
      subscription_anchor_end: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
      subscription_anchor_start: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
      subscription_id: BUILDER_SUBSCRIPTION_ID,
      trial_at: new Date(0).toISOString(),
    })
    if (stripeError)
      throw stripeError

    const { error: orgError } = await supabase.from('orgs').insert({
      created_by: USER_ID,
      customer_id: BUILDER_STRIPE_CUSTOMER_ID,
      id: BUILDER_ORG_ID,
      management_email: TEST_EMAIL,
      name: `Build upgrade builder org ${builderRunId.slice(0, 8)}`,
    })
    if (orgError)
      throw orgError

    const { error: orgUserError } = await supabase.from('org_users').insert({
      org_id: BUILDER_ORG_ID,
      rbac_role_name: 'org_super_admin',
      user_id: USER_ID,
    })
    if (orgUserError)
      throw orgUserError

    const { error: appError } = await supabase.from('apps').insert({
      app_id: BUILDER_APPNAME,
      icon_url: 'https://example.com/icon.png',
      name: 'Build upgrade builder app',
      owner_org: BUILDER_ORG_ID,
    })
    if (appError)
      throw appError
  })

  beforeEach(async () => {
    const supabase = getSupabaseClient()
    const today = new Date().toISOString().split('T')[0]

    await supabase.from('daily_build_time').delete().eq('app_id', BUILDER_APPNAME)
    await supabase.from('app_metrics_cache').delete().eq('org_id', BUILDER_ORG_ID)
    await supabase.from('processed_stripe_events').delete().eq('customer_id', BUILDER_STRIPE_CUSTOMER_ID)

    const { error: stripeError } = await supabase.from('stripe_info').update({
      bandwidth_exceeded: false,
      build_time_exceeded: true,
      is_good_plan: false,
      last_stripe_event_at: null,
      mau_exceeded: false,
      price_id: MAKER_MONTHLY_PRICE_ID,
      product_id: MAKER_PRODUCT_ID,
      storage_exceeded: false,
    }).eq('customer_id', BUILDER_STRIPE_CUSTOMER_ID)
    if (stripeError)
      throw stripeError

    const { error: buildTimeError } = await supabase.from('daily_build_time').insert({
      app_id: BUILDER_APPNAME,
      build_count: 3,
      build_time_unit: USAGE_OVER_MAKER_UNDER_TEAM,
      date: today,
    })
    if (buildTimeError)
      throw buildTimeError
  })

  afterAll(async () => {
    const supabase = getSupabaseClient()
    const errors: unknown[] = []
    const track = (error: unknown) => {
      if (error)
        errors.push(error)
    }
    track((await supabase.from('daily_build_time').delete().eq('app_id', BUILDER_APPNAME)).error)
    track((await supabase.from('apps').delete().eq('app_id', BUILDER_APPNAME)).error)
    track((await supabase.from('org_users').delete().eq('org_id', BUILDER_ORG_ID)).error)
    track((await supabase.from('orgs').delete().eq('id', BUILDER_ORG_ID)).error)
    track((await supabase.from('stripe_info').delete().eq('customer_id', BUILDER_STRIPE_CUSTOMER_ID)).error)
    if (errors.length)
      throw new AggregateError(errors, 'build-time-exceeded-builder teardown failed')
  })

  it('clears build_time_exceeded when usage fits the upgraded plan', async () => {
    await invokeCreatedOrUpdated(
      TEAM_MONTHLY_PRICE_ID,
      TEAM_PRODUCT_ID,
      MAKER_MONTHLY_PRICE_ID,
      MAKER_PRODUCT_ID,
      BUILDER_ORG_ID,
      BUILDER_STRIPE_CUSTOMER_ID,
      BUILDER_SUBSCRIPTION_ID,
    )

    const supabase = getSupabaseClient()
    const { data: stripeInfo } = await supabase
      .from('stripe_info')
      .select('build_time_exceeded, is_good_plan, product_id')
      .eq('customer_id', BUILDER_STRIPE_CUSTOMER_ID)
      .single()
    expect(stripeInfo?.product_id).toBe(TEAM_PRODUCT_ID)
    expect(stripeInfo?.build_time_exceeded).toBe(false)
    expect(stripeInfo?.is_good_plan).toBe(true)
    expect(await isBuildTimeAllowed(BUILDER_ORG_ID)).toBe(true)
  })
})

describe('build_time_exceeded after Solo trial converts to paid Solo monthly', () => {
  const SOLO_TEST_RUN_ID = randomUUID()
  const SOLO_ORG_ID = SOLO_TEST_RUN_ID
  const SOLO_SUBSCRIPTION_ID = `sub_solo_convert_${SOLO_TEST_RUN_ID.slice(0, 8)}`
  const SOLO_STRIPE_CUSTOMER_ID = `cus_solo_convert_${SOLO_TEST_RUN_ID.slice(0, 8)}`
  const SOLO_APPNAME = `com.solo.convert.${SOLO_TEST_RUN_ID.slice(0, 8)}`

  beforeAll(async () => {
    const supabase = getSupabaseClient()
    const nowMs = Date.now()
    const twoDaysAgoMs = nowMs - 2 * 24 * 60 * 60 * 1000
    const twoDaysAgoDate = new Date(twoDaysAgoMs).toISOString().split('T')[0]!

    const { error: stripeError } = await supabase.from('stripe_info').insert({
      bandwidth_exceeded: false,
      build_time_exceeded: true,
      customer_id: SOLO_STRIPE_CUSTOMER_ID,
      extra_mau: 0,
      is_good_plan: false,
      mau_exceeded: false,
      price_id: null,
      product_id: SOLO_PRODUCT_ID,
      status: null,
      storage_exceeded: false,
      subscription_anchor_end: new Date(twoDaysAgoMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
      subscription_anchor_start: new Date(twoDaysAgoMs).toISOString(),
      subscription_id: null,
      terminal_time_exceeded: true,
      trial_at: new Date(nowMs + 13 * 24 * 60 * 60 * 1000).toISOString(),
    })
    if (stripeError)
      throw stripeError

    const { error: orgError } = await supabase.from('orgs').insert({
      created_by: USER_ID,
      customer_id: SOLO_STRIPE_CUSTOMER_ID,
      id: SOLO_ORG_ID,
      management_email: TEST_EMAIL,
      name: `Solo conversion org ${SOLO_TEST_RUN_ID.slice(0, 8)}`,
    })
    if (orgError)
      throw orgError

    const { error: orgUserError } = await supabase.from('org_users').insert({
      org_id: SOLO_ORG_ID,
      rbac_role_name: 'org_super_admin',
      user_id: USER_ID,
    })
    if (orgUserError)
      throw orgUserError

    const { error: appError } = await supabase.from('apps').insert({
      app_id: SOLO_APPNAME,
      icon_url: 'https://example.com/icon.png',
      name: 'Solo conversion app',
      owner_org: SOLO_ORG_ID,
    })
    if (appError)
      throw appError

    const { error: buildTimeError } = await supabase.from('daily_build_time').insert({
      app_id: SOLO_APPNAME,
      build_count: 2,
      build_time_unit: USAGE_OVER_SOLO,
      date: twoDaysAgoDate,
    })
    if (buildTimeError)
      throw buildTimeError
  })

  afterAll(async () => {
    const supabase = getSupabaseClient()
    const errors: unknown[] = []
    const track = (error: unknown) => {
      if (error)
        errors.push(error)
    }
    track((await supabase.from('processed_stripe_events').delete().eq('customer_id', SOLO_STRIPE_CUSTOMER_ID)).error)
    track((await supabase.from('app_metrics_cache').delete().eq('org_id', SOLO_ORG_ID)).error)
    track((await supabase.from('daily_build_time').delete().eq('app_id', SOLO_APPNAME)).error)
    track((await supabase.from('apps').delete().eq('app_id', SOLO_APPNAME)).error)
    track((await supabase.from('org_users').delete().eq('org_id', SOLO_ORG_ID)).error)
    track((await supabase.from('orgs').delete().eq('id', SOLO_ORG_ID)).error)
    track((await supabase.from('stripe_info').delete().eq('customer_id', SOLO_STRIPE_CUSTOMER_ID)).error)
    if (errors.length)
      throw new AggregateError(errors, 'build-time-exceeded-solo-conversion teardown failed')
  })

  it('clears build_time_exceeded and terminal_time_exceeded immediately on same-product trial-to-paid conversion', async () => {
    expect(await isBuildTimeAllowed(SOLO_ORG_ID)).toBe(false)

    const nowSec = Math.floor(Date.now() / 1000)
    const c = createBackendContext(`evt_${randomUUID()}`, 'customer.subscription.created')
    const stripeEvent = {
      data: {
        object: {
          customer: SOLO_STRIPE_CUSTOMER_ID,
          id: SOLO_SUBSCRIPTION_ID,
          items: {
            data: [{
              current_period_end: nowSec + 30 * 24 * 60 * 60,
              current_period_start: nowSec,
              plan: {
                id: SOLO_MONTHLY_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
          status: 'active',
        },
      },
      type: 'customer.subscription.created',
    } as Stripe.CustomerSubscriptionCreatedEvent

    const stripeData = extractDataEvent(c, stripeEvent)
    const supabase = getSupabaseClient()
    const { data: org, error: orgError } = await supabase.from('orgs').select('*').eq('id', SOLO_ORG_ID).single()
    if (orgError)
      throw orgError
    const { data: currentStripeInfo, error: stripeInfoError } = await supabase
      .from('stripe_info')
      .select('*')
      .eq('customer_id', SOLO_STRIPE_CUSTOMER_ID)
      .single()
    if (stripeInfoError)
      throw stripeInfoError

    const originalStatus = stripeData.data.status
    expect(originalStatus).toBe('created')
    stripeData.data.status = resolveActiveSubscriptionStatus(
      originalStatus!,
      currentStripeInfo,
      stripeData.data.subscription_id,
      'paid',
    )
    expect(stripeData.data.status).toBe('succeeded')
    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(stripeData, currentStripeInfo, originalStatus)).toBe(true)

    await createdOrUpdated(c, stripeData, org!, currentStripeInfo, new Date().toISOString(), originalStatus)

    const { data: updatedStripeInfo, error: updatedError } = await supabase
      .from('stripe_info')
      .select('product_id, price_id, status, build_time_exceeded, terminal_time_exceeded, is_good_plan')
      .eq('customer_id', SOLO_STRIPE_CUSTOMER_ID)
      .single()
    if (updatedError)
      throw updatedError
    expect(updatedStripeInfo).toEqual({
      product_id: SOLO_PRODUCT_ID,
      price_id: SOLO_MONTHLY_PRICE_ID,
      status: 'succeeded',
      build_time_exceeded: false,
      terminal_time_exceeded: false,
      is_good_plan: true,
    })
    expect(await isBuildTimeAllowed(SOLO_ORG_ID)).toBe(true)
  })
})

describe('build_time_exceeded after past_due renewal recovers without plan change', () => {
  const PAST_DUE_RUN_ID = randomUUID()
  const PAST_DUE_ORG_ID = PAST_DUE_RUN_ID
  const PAST_DUE_SUBSCRIPTION_ID = `sub_past_due_recover_${PAST_DUE_RUN_ID.slice(0, 8)}`
  const PAST_DUE_STRIPE_CUSTOMER_ID = `cus_past_due_recover_${PAST_DUE_RUN_ID.slice(0, 8)}`
  const PAST_DUE_APPNAME = `com.pastdue.recover.${PAST_DUE_RUN_ID.slice(0, 8)}`

  beforeAll(async () => {
    const supabase = getSupabaseClient()
    const nowMs = Date.now()
    const thirtyDaysAgoMs = nowMs - 30 * 24 * 60 * 60 * 1000
    const twoDaysAgoMs = nowMs - 2 * 24 * 60 * 60 * 1000
    const twoDaysAgoDate = new Date(twoDaysAgoMs).toISOString().split('T')[0]!

    const { error: stripeError } = await supabase.from('stripe_info').insert({
      bandwidth_exceeded: false,
      build_time_exceeded: true,
      customer_id: PAST_DUE_STRIPE_CUSTOMER_ID,
      extra_mau: 0,
      is_good_plan: false,
      mau_exceeded: false,
      paid_at: new Date(thirtyDaysAgoMs).toISOString(),
      price_id: SOLO_MONTHLY_PRICE_ID,
      product_id: SOLO_PRODUCT_ID,
      status: 'succeeded',
      storage_exceeded: false,
      subscription_anchor_end: new Date(nowMs - 60_000).toISOString(),
      subscription_anchor_start: new Date(thirtyDaysAgoMs).toISOString(),
      subscription_id: PAST_DUE_SUBSCRIPTION_ID,
      terminal_time_exceeded: true,
      trial_at: new Date(0).toISOString(),
    })
    if (stripeError)
      throw stripeError

    const { error: orgError } = await supabase.from('orgs').insert({
      created_by: USER_ID,
      customer_id: PAST_DUE_STRIPE_CUSTOMER_ID,
      id: PAST_DUE_ORG_ID,
      management_email: TEST_EMAIL,
      name: `Past due recover org ${PAST_DUE_RUN_ID.slice(0, 8)}`,
    })
    if (orgError)
      throw orgError

    const { error: orgUserError } = await supabase.from('org_users').insert({
      org_id: PAST_DUE_ORG_ID,
      rbac_role_name: 'org_super_admin',
      user_id: USER_ID,
    })
    if (orgUserError)
      throw orgUserError

    const { error: appError } = await supabase.from('apps').insert({
      app_id: PAST_DUE_APPNAME,
      icon_url: 'https://example.com/icon.png',
      name: 'Past due recover app',
      owner_org: PAST_DUE_ORG_ID,
    })
    if (appError)
      throw appError

    const { error: buildTimeError } = await supabase.from('daily_build_time').insert({
      app_id: PAST_DUE_APPNAME,
      build_count: 2,
      build_time_unit: USAGE_OVER_SOLO,
      date: twoDaysAgoDate,
    })
    if (buildTimeError)
      throw buildTimeError
  })

  afterAll(async () => {
    const supabase = getSupabaseClient()
    const errors: unknown[] = []
    const track = (error: unknown) => {
      if (error)
        errors.push(error)
    }
    track((await supabase.from('processed_stripe_events').delete().eq('customer_id', PAST_DUE_STRIPE_CUSTOMER_ID)).error)
    track((await supabase.from('app_metrics_cache').delete().eq('org_id', PAST_DUE_ORG_ID)).error)
    track((await supabase.from('daily_build_time').delete().eq('app_id', PAST_DUE_APPNAME)).error)
    track((await supabase.from('apps').delete().eq('app_id', PAST_DUE_APPNAME)).error)
    track((await supabase.from('org_users').delete().eq('org_id', PAST_DUE_ORG_ID)).error)
    track((await supabase.from('orgs').delete().eq('id', PAST_DUE_ORG_ID)).error)
    track((await supabase.from('stripe_info').delete().eq('customer_id', PAST_DUE_STRIPE_CUSTOMER_ID)).error)
    if (errors.length)
      throw new AggregateError(errors, 'build-time-exceeded-past-due-recovery teardown failed')
  })

  it('keeps exceeded flags on past_due renewal and clears them when payment recovers', async () => {
    expect(await isBuildTimeAllowed(PAST_DUE_ORG_ID)).toBe(false)
    const supabase = getSupabaseClient()
    const { data: org, error: orgError } = await supabase.from('orgs').select('*').eq('id', PAST_DUE_ORG_ID).single()
    if (orgError)
      throw orgError

    const nowSec = Math.floor(Date.now() / 1000)
    const newStartSec = nowSec - 60
    const newEndSec = nowSec + 30 * 24 * 60 * 60

    // Step A: subscription renews into past_due -> stores new anchors and past_due_at, keeps exceeded flags.
    const pastDueEventId = `evt_${randomUUID()}`
    const pastDueCtx = createBackendContext(pastDueEventId, 'customer.subscription.updated')
    const pastDueEvent = {
      id: pastDueEventId,
      data: {
        object: {
          customer: PAST_DUE_STRIPE_CUSTOMER_ID,
          id: PAST_DUE_SUBSCRIPTION_ID,
          items: {
            data: [{
              current_period_end: newEndSec,
              current_period_start: newStartSec,
              plan: {
                id: SOLO_MONTHLY_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
          status: 'past_due',
        },
      },
      type: 'customer.subscription.updated',
    } as Stripe.CustomerSubscriptionUpdatedEvent
    pastDueCtx.set('stripeEvent', pastDueEvent)

    const { data: beforePastDueInfo, error: beforeErr } = await supabase
      .from('stripe_info')
      .select('*')
      .eq('customer_id', PAST_DUE_STRIPE_CUSTOMER_ID)
      .single()
    if (beforeErr)
      throw beforeErr

    const pastDueData = extractDataEvent(pastDueCtx, pastDueEvent)
    const pastDueOriginalStatus = pastDueData.data.status
    pastDueData.data.status = resolveActiveSubscriptionStatus(
      pastDueOriginalStatus!,
      beforePastDueInfo,
      pastDueData.data.subscription_id,
      'unpaid',
    )
    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(pastDueData, beforePastDueInfo, pastDueOriginalStatus)).toBe(false)
    await createdOrUpdated(pastDueCtx, pastDueData, org!, beforePastDueInfo, new Date(nowSec * 1000).toISOString(), pastDueOriginalStatus)

    const { data: afterPastDueInfo, error: afterPastDueErr } = await supabase
      .from('stripe_info')
      .select('*')
      .eq('customer_id', PAST_DUE_STRIPE_CUSTOMER_ID)
      .single()
    if (afterPastDueErr)
      throw afterPastDueErr
    expect(afterPastDueInfo.past_due_at).not.toBeNull()
    expect(afterPastDueInfo.build_time_exceeded).toBe(true)
    expect(afterPastDueInfo.is_good_plan).toBe(false)
    expect(await isBuildTimeAllowed(PAST_DUE_ORG_ID)).toBe(false)

    // Step B: payment succeeds and subscription recovers -> clears past_due_at, exceeded flags, and recomputes plan status.
    const recoveryEventId = `evt_${randomUUID()}`
    const recoveryCtx = createBackendContext(recoveryEventId, 'customer.subscription.updated')
    const recoveryEvent = {
      id: recoveryEventId,
      data: {
        object: {
          customer: PAST_DUE_STRIPE_CUSTOMER_ID,
          id: PAST_DUE_SUBSCRIPTION_ID,
          items: {
            data: [{
              current_period_end: newEndSec,
              current_period_start: newStartSec,
              plan: {
                id: SOLO_MONTHLY_PRICE_ID,
                interval: 'month',
                product: SOLO_PRODUCT_ID,
                usage_type: 'licensed',
              },
            }],
          },
          status: 'active',
        },
      },
      type: 'customer.subscription.updated',
    } as Stripe.CustomerSubscriptionUpdatedEvent
    recoveryCtx.set('stripeEvent', recoveryEvent)

    const recoveryData = extractDataEvent(recoveryCtx, recoveryEvent)
    const recoveryOriginalStatus = recoveryData.data.status
    recoveryData.data.status = resolveActiveSubscriptionStatus(
      recoveryOriginalStatus!,
      afterPastDueInfo,
      recoveryData.data.subscription_id,
      'paid',
    )
    expect(recoveryData.data.status).toBe('succeeded')
    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(recoveryData, afterPastDueInfo, recoveryOriginalStatus)).toBe(true)
    await createdOrUpdated(recoveryCtx, recoveryData, org!, afterPastDueInfo, new Date((nowSec + 10) * 1000).toISOString(), recoveryOriginalStatus)

    const { data: recoveredInfo, error: recoveredErr } = await supabase
      .from('stripe_info')
      .select('past_due_at, status, build_time_exceeded, terminal_time_exceeded, is_good_plan')
      .eq('customer_id', PAST_DUE_STRIPE_CUSTOMER_ID)
      .single()
    if (recoveredErr)
      throw recoveredErr
    expect(recoveredInfo).toEqual({
      past_due_at: null,
      status: 'succeeded',
      build_time_exceeded: false,
      terminal_time_exceeded: false,
      is_good_plan: true,
    })
    expect(await isBuildTimeAllowed(PAST_DUE_ORG_ID)).toBe(true)
  })
})

describe('invoice payment SQL queries reset all six quota flags in Postgres', () => {
  const SQL_RUN_ID = randomUUID()
  const SQL_CUSTOMER_ID = `cus_sql_reset_${SQL_RUN_ID.slice(0, 8)}`
  const SQL_SUBSCRIPTION_ID = `sub_sql_reset_${SQL_RUN_ID.slice(0, 8)}`

  const exceededFlags = {
    bandwidth_exceeded: true,
    build_time_exceeded: true,
    is_good_plan: false,
    mau_exceeded: true,
    storage_exceeded: true,
    terminal_time_exceeded: true,
  }

  beforeAll(async () => {
    const supabase = getSupabaseClient()
    const nowMs = Date.now()
    const { error } = await supabase.from('stripe_info').insert({
      ...exceededFlags,
      customer_id: SQL_CUSTOMER_ID,
      extra_mau: 0,
      price_id: SOLO_MONTHLY_PRICE_ID,
      product_id: SOLO_PRODUCT_ID,
      status: 'created',
      subscription_anchor_end: new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString(),
      subscription_anchor_start: new Date(nowMs).toISOString(),
      subscription_id: SQL_SUBSCRIPTION_ID,
      trial_at: new Date(0).toISOString(),
    })
    if (error)
      throw error
  })

  afterAll(async () => {
    const supabase = getSupabaseClient()
    const { error } = await supabase.from('stripe_info').delete().eq('customer_id', SQL_CUSTOMER_ID)
    if (error)
      throw error
  })

  async function withPgDb<T>(run: (pgDb: ReturnType<typeof getPgExecutor>) => Promise<T>): Promise<T> {
    const c = createBackendContext(`evt_sql_${randomUUID()}`)
    const pgClient = await getPgClient(c, false)
    try {
      return await run(getPgExecutor(pgClient))
    }
    finally {
      closeClient(c, pgClient)
    }
  }

  it('resets all six flags across applyStripeInfoInvoicePayment, validateAndClearPastDueOnPaidInvoice, and clearStripeInfoPastDueOnInvoicePayment', async () => {
    const supabase = getSupabaseClient()
    const nowMs = Date.now()
    const nowIso = new Date(nowMs).toISOString()

    await withPgDb(pgDb => applyStripeInfoInvoicePayment.run(pgDb, {
      occurredAt: nowIso,
      invoiceExtraMau: null,
      customerId: SQL_CUSTOMER_ID,
    }))

    const { data: appliedRow, error: appliedErr } = await supabase
      .from('stripe_info')
      .select('status, is_good_plan, mau_exceeded, storage_exceeded, bandwidth_exceeded, build_time_exceeded, terminal_time_exceeded')
      .eq('customer_id', SQL_CUSTOMER_ID)
      .single()
    if (appliedErr)
      throw appliedErr
    expect(appliedRow).toEqual({
      status: 'succeeded',
      is_good_plan: true,
      mau_exceeded: false,
      storage_exceeded: false,
      bandwidth_exceeded: false,
      build_time_exceeded: false,
      terminal_time_exceeded: false,
    })

    const pastDueAtIso = new Date(nowMs + 1000).toISOString()
    const { error: markPastDueErr } = await supabase
      .from('stripe_info')
      .update({ ...exceededFlags, past_due_at: pastDueAtIso })
      .eq('customer_id', SQL_CUSTOMER_ID)
    if (markPastDueErr)
      throw markPastDueErr

    const recoveryIso = new Date(nowMs + 2000).toISOString()
    const clearedRows = await withPgDb(pgDb => validateAndClearPastDueOnPaidInvoice.run(pgDb, {
      occurredAt: recoveryIso,
      customerId: SQL_CUSTOMER_ID,
      subscriptionId: SQL_SUBSCRIPTION_ID,
      needsRecoveryValidation: true,
    }))
    expect(clearedRows).toEqual([{ status: 'succeeded', cleared_past_due: true }])

    const { data: validatedRow, error: validatedErr } = await supabase
      .from('stripe_info')
      .select('past_due_at, is_good_plan, mau_exceeded, storage_exceeded, bandwidth_exceeded, build_time_exceeded, terminal_time_exceeded')
      .eq('customer_id', SQL_CUSTOMER_ID)
      .single()
    if (validatedErr)
      throw validatedErr
    expect(validatedRow).toEqual({
      past_due_at: null,
      is_good_plan: true,
      mau_exceeded: false,
      storage_exceeded: false,
      bandwidth_exceeded: false,
      build_time_exceeded: false,
      terminal_time_exceeded: false,
    })

    // A non-recovery renewal check when past_due_at is already NULL does not clobber exceeded flags.
    const { error: setOverLimitErr } = await supabase
      .from('stripe_info')
      .update({ is_good_plan: false, build_time_exceeded: true })
      .eq('customer_id', SQL_CUSTOMER_ID)
    if (setOverLimitErr)
      throw setOverLimitErr

    const nonRecoveryRows = await withPgDb(pgDb => validateAndClearPastDueOnPaidInvoice.run(pgDb, {
      occurredAt: new Date(nowMs + 3000).toISOString(),
      customerId: SQL_CUSTOMER_ID,
      subscriptionId: SQL_SUBSCRIPTION_ID,
      needsRecoveryValidation: true,
    }))
    expect(nonRecoveryRows).toEqual([{ status: 'succeeded', cleared_past_due: false }])

    const { data: untouchedRow, error: untouchedErr } = await supabase
      .from('stripe_info')
      .select('is_good_plan, build_time_exceeded')
      .eq('customer_id', SQL_CUSTOMER_ID)
      .single()
    if (untouchedErr)
      throw untouchedErr
    expect(untouchedRow).toEqual({
      is_good_plan: false,
      build_time_exceeded: true,
    })

    const { error: markPastDueAgainErr } = await supabase
      .from('stripe_info')
      .update({ ...exceededFlags, past_due_at: new Date(nowMs + 4000).toISOString() })
      .eq('customer_id', SQL_CUSTOMER_ID)
    if (markPastDueAgainErr)
      throw markPastDueAgainErr

    await withPgDb(pgDb => clearStripeInfoPastDueOnInvoicePayment.run(pgDb, {
      occurredAt: new Date(nowMs + 5000).toISOString(),
      customerId: SQL_CUSTOMER_ID,
    }))

    const { data: clearedAgainRow, error: clearedAgainErr } = await supabase
      .from('stripe_info')
      .select('past_due_at, is_good_plan, mau_exceeded, storage_exceeded, bandwidth_exceeded, build_time_exceeded, terminal_time_exceeded')
      .eq('customer_id', SQL_CUSTOMER_ID)
      .single()
    if (clearedAgainErr)
      throw clearedAgainErr
    expect(clearedAgainRow).toEqual({
      past_due_at: null,
      is_good_plan: true,
      mau_exceeded: false,
      storage_exceeded: false,
      bandwidth_exceeded: false,
      build_time_exceeded: false,
      terminal_time_exceeded: false,
    })
  })
})