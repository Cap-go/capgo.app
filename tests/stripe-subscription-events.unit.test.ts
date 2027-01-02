import type { StripeData } from '../backend/functions/_backend/utils/stripe.ts'
import { describe, expect, it } from 'vitest'
import { stripeEventTestUtils } from '../backend/functions/_backend/triggers/stripe_event.ts'
import { extractDataEvent } from '../backend/functions/_backend/utils/stripe_event.ts'

const {
  shouldRecomputePlanStatusAfterStripeSubscriptionChange,
  shouldRefreshPlanStatusAfterStripeSubscriptionChange,
} = stripeEventTestUtils

const mockContext = {
  get: () => 'test-request-id',
} as any

function makeSubscriptionItem({
  currentPeriodEnd = 1_714_517_200,
  interval,
  priceId,
  productId,
  usageType = 'licensed',
}: {
  currentPeriodEnd?: number
  interval: 'month' | 'year'
  priceId: string
  productId: string
  usageType?: 'licensed' | 'metered'
}) {
  return {
    current_period_end: currentPeriodEnd,
    current_period_start: 1_711_925_200,
    plan: {
      id: priceId,
      interval,
      product: productId,
      usage_type: usageType,
    },
  } as any
}

describe('stripe subscription event classification', () => {
  it.concurrent('detects product and price changes that need plan status recompute', () => {
    const stripeData = extractDataEvent(mockContext, {
      data: {
        object: {
          customer: 'cus_recompute',
          id: 'sub_recompute',
          items: {
            data: [
              makeSubscriptionItem({
                interval: 'month',
                priceId: 'price_team',
                productId: 'prod_team',
              }),
            ],
          },
          status: 'active',
        },
        previous_attributes: {
          items: {
            data: [
              makeSubscriptionItem({
                interval: 'month',
                priceId: 'price_maker',
                productId: 'prod_maker',
              }),
            ],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)

    expect(shouldRecomputePlanStatusAfterStripeSubscriptionChange(stripeData)).toBe(true)
  })

  it.concurrent('skips plan status recompute when price and product stay unchanged', () => {
    expect(shouldRecomputePlanStatusAfterStripeSubscriptionChange({
      data: {
        product_id: 'prod_same',
        price_id: 'price_same',
        customer_id: 'cus_same',
      } as StripeData['data'],
      previousProductId: 'prod_same',
      previousPriceId: 'price_same',
    } satisfies Pick<StripeData, 'data' | 'previousPriceId' | 'previousProductId'>)).toBe(false)
  })

  it.concurrent('refreshes on trial-to-paid conversion on the same product', () => {
    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(
      {
        data: {
          product_id: 'prod_solo',
          price_id: 'price_solo_m',
          customer_id: 'cus_trial_convert',
          status: 'succeeded',
          subscription_id: 'sub_1',
          subscription_anchor_start: '2026-06-01T00:00:00.000Z',
          subscription_anchor_end: '2026-07-01T00:00:00.000Z',
        } as StripeData['data'],
        previousProductId: undefined,
        previousPriceId: undefined,
      },
      {
        product_id: 'prod_solo',
        price_id: null,
        status: null,
        subscription_id: null,
        subscription_anchor_start: null,
        subscription_anchor_end: null,
      },
      'created',
    )).toBe(true)
  })

  it.concurrent('refreshes on recovery from past_due_at without plan or anchor changes', () => {
    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(
      {
        data: {
          product_id: 'prod_solo',
          price_id: 'price_solo_m',
          customer_id: 'cus_past_due_recovery',
          status: 'succeeded',
          subscription_id: 'sub_grace',
          subscription_anchor_start: '2026-07-01T00:00:00.000Z',
          subscription_anchor_end: '2026-08-01T00:00:00.000Z',
          extra_mau: 0,
        } as StripeData['data'],
        previousProductId: undefined,
        previousPriceId: undefined,
      },
      {
        product_id: 'prod_solo',
        price_id: 'price_solo_m',
        status: 'succeeded',
        subscription_id: 'sub_grace',
        subscription_anchor_start: '2026-07-01 00:00:00+00',
        subscription_anchor_end: '2026-08-01 00:00:00+00',
        extra_mau: 0,
        past_due_at: '2026-07-01 00:00:00+00',
      },
      'updated',
    )).toBe(true)

    expect(shouldRefreshPlanStatusAfterStripeSubscriptionChange(
      {
        data: {
          product_id: 'prod_solo',
          price_id: 'price_solo_m',
          customer_id: 'cus_past_due_still',
          status: 'past_due',
          subscription_id: 'sub_grace',
          subscription_anchor_start: '2026-07-01T00:00:00.000Z',
          subscription_anchor_end: '2026-08-01T00:00:00.000Z',
          extra_mau: 0,
        } as StripeData['data'],
        previousProductId: undefined,
        previousPriceId: undefined,
      },
      {
        product_id: 'prod_solo',
        price_id: 'price_solo_m',
        status: 'succeeded',
        subscription_id: 'sub_grace',
        subscription_anchor_start: '2026-06-01 00:00:00+00',
        subscription_anchor_end: '2026-07-01 00:00:00+00',
        extra_mau: 0,
        past_due_at: null,
      },
      'past_due',
    )).toBe(false)
  })

  it.concurrent('uses the licensed subscription item for cancel-at-period-end timestamps', () => {
    const stripeData = extractDataEvent(mockContext, {
      data: {
        object: {
          cancel_at_period_end: true,
          customer: 'cus_multi_item',
          id: 'sub_multi_item',
          items: {
            data: [
              makeSubscriptionItem({
                currentPeriodEnd: 1_720_000_000,
                interval: 'month',
                priceId: 'price_metered',
                productId: 'prod_metered',
                usageType: 'metered',
              }),
              makeSubscriptionItem({
                currentPeriodEnd: 1_714_517_200,
                interval: 'month',
                priceId: 'price_licensed',
                productId: 'prod_licensed',
              }),
            ],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)

    expect(stripeData.data.canceled_at).toBe('2024-04-30T22:46:40.000Z')
    expect(stripeData.data.product_id).toBe('prod_licensed')
    expect(stripeData.data.price_id).toBe('price_licensed')
  })

  it.concurrent('maps subscription trial end to the stored trial date', () => {
    const stripeData = extractDataEvent(mockContext, {
      data: {
        object: {
          customer: 'cus_trial_extended',
          id: 'sub_trial_extended',
          items: {
            data: [
              makeSubscriptionItem({
                interval: 'month',
                priceId: 'price_monthly_trial',
                productId: 'prod_trial',
              }),
            ],
          },
          trial_end: 1_722_470_400,
        },
      },
      type: 'customer.subscription.updated',
    } as any)

    expect(stripeData.data.trial_at).toBe('2024-08-01T00:00:00.000Z')
  })

  it.concurrent('marks Stripe past_due subscription events for payment health metrics', () => {
    const stripeData = extractDataEvent(mockContext, {
      data: {
        object: {
          customer: 'cus_past_due_metric',
          id: 'sub_past_due_metric',
          status: 'past_due',
          items: {
            data: [
              makeSubscriptionItem({
                interval: 'month',
                priceId: 'price_monthly_past_due',
                productId: 'prod_past_due',
              }),
            ],
          },
        },
      },
      type: 'customer.subscription.updated',
    } as any)

    expect(stripeData.data.status).toBe('past_due')
  })

  it.concurrent('tags churn from unresolved past due subscriptions', () => {
    expect(stripeEventTestUtils.getChurnReason(
      { status: 'succeeded', past_due_at: '2026-04-01T00:00:00.000Z' },
      { status: 'canceled' },
    )).toBe('past_due_unresolved')
    expect(stripeEventTestUtils.getChurnReason(
      { status: 'succeeded', past_due_at: null },
      { status: 'canceled' },
    )).toBeNull()
  })
})
