import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { scheduleAffonsoSignup } from '../utils/affonso.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { checkPermission } from '../utils/rbac.ts'
import { createBankTransferSubscription, createCheckout, EXTRA_MAU_UNIT, isStripeProductId, MAX_EXTRA_MAU } from '../utils/stripe.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { getEnv } from '../utils/utils.ts'
import { limit, where } from '../utils/reylo_clauses.ts'
import { plansFull } from '../utils/shared_queries/billing.generated.ts'
import { orgBillingById } from '../utils/shared_queries/lookups.ts'

interface CheckoutData {
  priceId: string
  clientReferenceId?: string
  recurrence: 'month' | 'year'
  attributionId?: string
  datafastVisitorId?: string
  datafastSessionId?: string
  affonsoReferral?: string
  successUrl: string
  cancelUrl: string
  orgId: string
  // Enterprise MAU slider: MAU bought on top of the plan allowance.
  extraMau?: number
  // Request an in-app embedded Checkout session instead of a hosted page URL.
  embedded?: boolean
  // Yearly plans can be invoiced and paid by bank transfer.
  paymentMethod?: 'card' | 'bank_transfer'
  // One of the plan price's Stripe currencies (see private/plan_prices).
  currency?: string
  // Skip the regional discount and buy the full price (see private/plan_prices).
  standardPrice?: boolean
}

function parseExtraMau(value: unknown) {
  if (value === undefined || value === null || value === 0)
    return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_EXTRA_MAU || value % EXTRA_MAU_UNIT !== 0)
    throw simpleError('invalid_extra_mau', `extraMau must be a multiple of ${EXTRA_MAU_UNIT} between 0 and ${MAX_EXTRA_MAU}`)
  return value
}

function parsePlanId(value: unknown): string {
  if (!isStripeProductId(value))
    throw simpleError('invalid_stripe_product_id', 'Invalid Stripe product ID')
  return value
}

// Only Enterprise sells extra MAU.
async function getExtraMauCheckout(c: Context, planId: string, extraMau: number) {
  if (extraMau <= 0)
    return undefined
  let plan: { name: string, mau: number } | null = null
  const pg = await getPgClient(c)
  try {
    const [row] = await plansFull.extend(where`${plansFull.$stripe_id} = ${planId}`, limit(1)).run(pg)
    plan = row ? { name: row.name, mau: Number(row.mau) } : null
  }
  catch {}
  finally {
    closeClient(c, pg)
  }
  if (plan?.name !== 'Enterprise')
    throw simpleError('extra_mau_not_allowed', 'Extra MAU is only available on the Enterprise plan', { planId })
  return { includedMau: plan.mau, extraMau }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

app.post('/', middlewareAuth, async (c) => {
  const body = await parseBody<CheckoutData>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post stripe checkout body', body })
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw simpleError('invalid_json_body', 'Invalid JSON body')
  const extraMau = parseExtraMau(body.extraMau)

  if (typeof body.orgId !== 'string' || !body.orgId)
    throw simpleError('no_org_id_provided', 'No org_id provided')

  const authorization = c.get('authorization')
  if (!authorization)
    throw simpleError('not_authorized', 'Not authorized')

  // Get user ID from auth context (already validated by middlewareAuth)
  const authContext = c.get('auth')
  if (!authContext?.userId)
    throw simpleError('not_authorized', 'Not authorized')

  cloudlog({ requestId: c.get('requestId'), message: 'auth', auth: authContext.userId })
  // Authenticated context - RLS will enforce access based on JWT
  let org: { customer_id: string | null } | null = null
  try {
    org = await withRlsContext(c, authPrincipal(c), client => orgBillingById(body.orgId).run(client).then(rows => rows[0] ?? null))
  }
  catch {}
  if (!org)
    throw simpleError('not_authorized', 'Not authorized')
  if (!org.customer_id)
    throw simpleError('no_customer', 'No customer')

  if (!await checkPermission(c, 'org.update_billing', { orgId: body.orgId }))
    throw simpleError('not_authorize', 'Not authorize')

  cloudlog({ requestId: c.get('requestId'), message: 'user', org })
  const planId = parsePlanId(body.priceId)
  const extraMauCheckout = await getExtraMauCheckout(c, planId, extraMau)
  scheduleAffonsoSignup(c, body.affonsoReferral)
  const checkoutOptions = {
    clientReferenceId: body.clientReferenceId,
    attributionId: body.attributionId,
    datafastAttribution: {
      visitorId: body.datafastVisitorId,
      sessionId: body.datafastSessionId,
    },
    affonsoReferral: body.affonsoReferral,
    extraMau: extraMauCheckout,
    embedded: body.embedded === true,
    currency: typeof body.currency === 'string' ? body.currency : undefined,
    standardPrice: body.standardPrice === true,
  }
  if (body.paymentMethod === 'bank_transfer') {
    if ((body.recurrence ?? 'month') !== 'year')
      throw simpleError('bank_transfer_yearly_only', 'Bank transfer is only available on yearly plans')
    return c.json(await createBankTransferSubscription(c, org.customer_id, planId, checkoutOptions))
  }
  const checkout = await createCheckout(c, org.customer_id, body.recurrence ?? 'month', planId, body.successUrl ?? `${getEnv(c, 'WEBAPP_URL')}/app/usage`, body.cancelUrl ?? `${getEnv(c, 'WEBAPP_URL')}/app/usage`, checkoutOptions)
  return c.json(checkout)
})
