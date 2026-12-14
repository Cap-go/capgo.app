import type { ReyloRows } from '../reylo.generated.ts'
import { isCurrentCard } from '../utils/card_expiry.ts'
import { scheduleAffonsoSignup } from '../utils/affonso.ts'
import { getInvoiceEmailPreferences, updateInvoiceEmailPreferences } from '../utils/invoice_email.ts'
import { changeBillingCurrency, getBillingCurrencyState, getCurrencyTransitionPreview } from '../utils/stripe_billing_currency.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Permission } from '../utils/rbac.ts'
import { syncBillingProfile } from '../utils/stripe_billing_profile_sync.ts'
import { Hono } from 'hono/tiny'
import { recordCancelAttempt, recordCancelAttemptCanceled, recordFounderCallClick, showsFounderCall } from '../utils/cancel_attempt.ts'
import { acceptCancelSaveOffer, completeCreditsOfferAfterCancel, declineCancelSaveOffer, getCancelSaveAlternatives, parseOfferId, prepareCancelSaveOffer } from '../utils/cancel_save_offer.ts'
import { getInvoiceDocument } from '../utils/invoice_document.ts'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { checkPermission } from '../utils/rbac.ts'
import {
  createCardSetupIntent,
  downgradeSubscription,
  getInAppBillingContext,
  getOpenInvoicePaymentSecret,
  getOpenInvoiceSummary,
  getSavedCards,
  getSubscriptionSummary,
  listInvoices,
  parseCancelComment,
  parseCancelFeedback,
  parsePauseMonths,
  parsePaymentMethodRole,
  pauseSubscription,
  payOpenInvoice,
  removeBackupCard,
  resumeSubscription,
  savePaymentMethodFromIntent,
  scheduleSubscriptionCancel,
  switchSubscriptionToYearly,
} from '../utils/stripe_in_app.ts'
import { addBillingTaxId, getBillingProfile, removeBillingTaxId, updateBillingDetails } from '../utils/stripe_billing_profile.ts'
import { getBillingDiscounts } from '../utils/stripe_billing_discounts.ts'
import { ensureOrgStripeCustomerId } from '../utils/stripe_org.ts'
import { TRIAL_CARD_DAYS } from '../utils/direct_offer.ts'
import { cancelTrialPlan, getTrialPlanSummary, hasActiveCardTrial, isOrgRequiringCardForTrial, listSchedulableTrialPlans, parseTrialPlanInterval, scheduleTrialPlan, startTrialPlanNow, startTrialWithCard } from '../utils/stripe_trial_plan.ts'
import { authPrincipal, queryJsonOne, withRlsContext } from '../utils/pg_rls.ts'

// In-app billing: replaces the Stripe billing portal and hosted invoice page.

interface OrgBody {
  orgId?: string
}

interface PaymentMethodBody extends OrgBody {
  intentId?: string
  role?: unknown
}

interface RemovePaymentMethodBody extends OrgBody {
  paymentMethodId?: string
}

interface TrialPlanBody extends OrgBody {
  currency?: unknown
  amount?: unknown
  standardPrice?: unknown
  affonsoReferral?: unknown
  datafastVisitorId?: unknown
  datafastSessionId?: unknown
  // Optional Stripe product id; when set, updates the onboarding plan before scheduling.
  productId?: unknown
  // Optional billing interval ('year' or 'month'); defaults to 'month' when omitted.
  interval?: unknown
}

interface PauseBody extends OrgBody {
  months?: unknown
}

interface DowngradeBody extends OrgBody {
  targetProductId?: unknown
}

interface CancelBody extends OrgBody {
  reason?: unknown
  comment?: unknown
  // The save offer shown before this cancel, recorded as declined.
  offerId?: unknown
  // The cancel attempt returned by /cancel-offer, marked canceled.
  attemptId?: unknown
}

interface CancelOfferBody extends OrgBody {
  reason?: unknown
  offerId?: unknown
  // Accepting credits also cancels the plan: the comment goes to Stripe with it.
  comment?: unknown
  attemptId?: unknown
}

type AppContext = Context<MiddlewareKeyVariables>

async function authorizedCustomerId(c: AppContext, orgId: string | undefined, permission: Permission) {
  if (typeof orgId !== 'string' || !orgId.trim())
    throw simpleError('invalid_body', 'Missing orgId')
  const authorization = c.get('authorization')
  if (!authorization || !c.get('auth')?.userId)
    throw simpleError('not_authorized', 'Not authorized')

  // Authenticated client: RLS only returns orgs the caller belongs to.
  let org: { customer_id: string | null } | null = null
  try {
    org = await withRlsContext(c, authPrincipal(c), client => queryJsonOne<ReyloRows['json.resolveBillingContext']>(
      client,
      'SELECT customer_id FROM public.orgs WHERE id = $1',
      [orgId],
    ))
  }
  catch {}
  if (!org)
    throw simpleError('not_authorized', 'Not authorized')
  if (!await checkPermission(c, permission, { orgId }))
    throw simpleError('not_authorized', 'Not authorized')
  if (!org.customer_id)
    throw simpleError('no_customer', 'No customer')

  return org.customer_id
}

async function resolveBillingContext(c: AppContext, orgId: string | undefined, permission: Permission) {
  const existing = await authorizedCustomerId(c, orgId, permission)
  return provisionBillingContext(c, orgId!, existing)
}

async function provisionBillingContext(c: AppContext, orgId: string, existing: string) {
  const customerId = await ensureOrgStripeCustomerId(c, orgId, existing)
  if (!customerId)
    throw quickError(503, 'customer_provisioning', 'Billing account setup is still in progress. Please try again in a moment.', { retryAfterSeconds: 5 })

  return await getInAppBillingContext(c, customerId)
}

export const app = new Hono<MiddlewareKeyVariables>()

app.use('*', useCors)

app.post('/overview', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_billing')
  const [{ card, backupCard }, subscription, invoices, openInvoice, trialPlan] = await Promise.all([
    getSavedCards(c, ctx),
    getSubscriptionSummary(c, ctx),
    listInvoices(ctx),
    getOpenInvoiceSummary(c, ctx),
    getTrialPlanSummary(c, ctx).catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'overview trial plan failed', orgId: body.orgId, error })
      return null
    }),
  ])
  return c.json({ publishableKey: ctx.publishableKey, card, backupCard, subscription, invoices, openInvoice, trialPlan })
})

// Profile is separate so a Stripe profile failure never hides cards or invoices.
app.post('/profile', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_billing')
  return c.json(await getBillingProfile(ctx))
})

app.post('/profile/update', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { details?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  const details = await updateBillingDetails(ctx, body.details)
  await syncBillingProfile(c, ctx)
  return c.json(details)
})

app.post('/tax-id/add', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { taxId?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await addBillingTaxId(ctx, body.taxId))
})

app.post('/tax-id/remove', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { taxIdId?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  await removeBillingTaxId(ctx, body.taxIdId)
  return c.json({ status: 'ok' })
})

app.post('/discounts', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_billing')
  return c.json(await getBillingDiscounts(c, ctx))
})

// Trial card prompt: card on file and the onboarding plan that starts when the trial ends.
function trialCurrency(value: unknown) {
  if (typeof value === 'string' && /^[a-z]{3}$/.test(value))
    return value
  throw simpleError('invalid_currency', 'Choose a billing currency')
}

app.post('/trial-eligibility', middlewareAuth, async (c) => {
  const body = await parseBody<TrialPlanBody>(c)
  await authorizedCustomerId(c, body?.orgId, 'org.read_billing')
  return c.json({ requiresCardForTrial: await isOrgRequiringCardForTrial(c, null, body.orgId!) })
})

app.post('/trial-plan', middlewareAuth, async (c) => {
  const body = await parseBody<TrialPlanBody>(c)
  const currency = body?.currency === undefined ? undefined : trialCurrency(body.currency)
  const ctx = await resolveBillingContext(c, body?.orgId, 'org.update_billing')
  const [cards, plan, plans] = await Promise.all([
    getSavedCards(c, ctx),
    getTrialPlanSummary(c, ctx),
    listSchedulableTrialPlans(c, ctx, currency, body.standardPrice === true),
  ])
  return c.json({
    card: cards.card && isCurrentCard(cards.card.expMonth, cards.card.expYear) ? cards.card : null,
    plan,
    plans,
    requiresCardForTrial: await isOrgRequiringCardForTrial(c, ctx, body.orgId!, plan),
    cardTrialActive: hasActiveCardTrial(plan),
    trialDays: TRIAL_CARD_DAYS,
  })
})

function optionalString(value: unknown) {
  return typeof value === 'string' ? value : undefined
}

app.post('/trial-plan/schedule', middlewareAuth, async (c) => {
  const body = await parseBody<TrialPlanBody>(c)
  const existing = await authorizedCustomerId(c, body?.orgId, 'org.update_billing')
  const interval = parseTrialPlanInterval(body.interval)
  const ctx = await provisionBillingContext(c, body.orgId!, existing)
  scheduleAffonsoSignup(c, body.affonsoReferral)
  const plan = await scheduleTrialPlan(c, ctx, body.orgId!, {
    affonsoReferral: optionalString(body.affonsoReferral),
    datafastVisitorId: optionalString(body.datafastVisitorId),
    datafastSessionId: optionalString(body.datafastSessionId),
  }, optionalString(body.productId), interval)
  return c.json({ plan })
})

app.post('/trial-plan/start-with-card', middlewareAuth, async (c) => {
  const body = await parseBody<TrialPlanBody>(c)
  const existing = await authorizedCustomerId(c, body?.orgId, 'org.update_billing')
  const interval = parseTrialPlanInterval(body.interval) ?? 'month'
  if (typeof body.amount !== 'number' || !Number.isSafeInteger(body.amount) || body.amount <= 0)
    throw simpleError('invalid_trial_price', 'Confirm the trial plan price')
  const currency = trialCurrency(body.currency)
  const productId = optionalString(body.productId)?.trim()
  if (!productId)
    throw simpleError('invalid_trial_plan', 'Choose a plan before starting your trial')
  const ctx = await provisionBillingContext(c, body.orgId!, existing)
  scheduleAffonsoSignup(c, body.affonsoReferral)
  return c.json(await startTrialWithCard(c, ctx, body.orgId!, {
    affonsoReferral: optionalString(body.affonsoReferral),
    datafastVisitorId: optionalString(body.datafastVisitorId),
    datafastSessionId: optionalString(body.datafastSessionId),
  }, productId, interval, { currency, amount: body.amount, standardPrice: body.standardPrice === true }))
})

// Start the trial plan today and charge the saved card instead of waiting for the trial end.
app.post('/trial-plan/start-now', middlewareAuth, async (c) => {
  const body = await parseBody<TrialPlanBody>(c)
  const existing = await authorizedCustomerId(c, body?.orgId, 'org.update_billing')
  const interval = parseTrialPlanInterval(body.interval)
  const hasQuote = body.amount !== undefined || body.currency !== undefined
  if (hasQuote && (typeof body.amount !== 'number' || !Number.isSafeInteger(body.amount) || body.amount <= 0))
    throw simpleError('invalid_trial_price', 'Confirm the plan price')
  const quote = typeof body.amount === 'number' ? { currency: trialCurrency(body.currency), amount: body.amount } : undefined
  const ctx = await provisionBillingContext(c, body.orgId!, existing)
  scheduleAffonsoSignup(c, body.affonsoReferral)
  return c.json(await startTrialPlanNow(c, ctx, body.orgId!, {
    affonsoReferral: optionalString(body.affonsoReferral),
    datafastVisitorId: optionalString(body.datafastVisitorId),
    datafastSessionId: optionalString(body.datafastSessionId),
  }, optionalString(body.productId), interval, quote))
})

app.post('/trial-plan/cancel', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json({ plan: await cancelTrialPlan(c, ctx, body.orgId!) })
})

app.post('/setup-intent', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await createCardSetupIntent(ctx))
})

app.post('/payment-method', middlewareAuth, async (c) => {
  const body = await parseBody<PaymentMethodBody>(c)
  if (typeof body.intentId !== 'string')
    throw simpleError('invalid_intent_id', 'Missing intentId')
  const role = parsePaymentMethodRole(body.role)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json({ card: await savePaymentMethodFromIntent(c, ctx, body.intentId, role) })
})

app.post('/remove-backup-card', middlewareAuth, async (c) => {
  const body = await parseBody<RemovePaymentMethodBody>(c)
  if (typeof body.paymentMethodId !== 'string' || !/^pm_\w+$/.test(body.paymentMethodId))
    throw simpleError('invalid_payment_method', 'Missing paymentMethodId')
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await removeBackupCard(c, ctx, body.paymentMethodId))
})

// Before canceling: the offer to stay (a discount, or credits instead of the plan), plus pause/downgrade options.
app.post('/cancel-offer', middlewareAuth, async (c) => {
  const body = await parseBody<CancelOfferBody>(c)
  const feedback = parseCancelFeedback(body.reason)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  const [offer, alternatives] = await Promise.all([
    prepareCancelSaveOffer(c, ctx, body.orgId!, feedback).catch((error) => {
      // The offer is optional: the customer can always cancel.
      cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save offer failed', orgId: body.orgId, error })
      return null
    }),
    getCancelSaveAlternatives(c, ctx).catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save alternatives failed', orgId: body.orgId, error })
      return { pauseAvailable: false, downgradeOption: null }
    }),
  ])
  const founderCall = showsFounderCall(feedback)
  const attemptId = await recordCancelAttempt(c, { orgId: body.orgId!, customerId: ctx.customerId, reason: feedback, offerId: offer?.id ?? null, founderCall })
  return c.json({ offer, founderCall, attemptId, pauseAvailable: alternatives.pauseAvailable, downgradeOption: alternatives.downgradeOption })
})

// The customer opened the booking link of the founder call.
app.post('/cancel-offer/founder-click', middlewareAuth, async (c) => {
  const body = await parseBody<CancelOfferBody>(c)
  const attemptId = parseOfferId(body.attemptId)
  if (!attemptId)
    throw simpleError('invalid_attempt_id', 'Missing attemptId')
  await resolveBillingContext(c, body.orgId, 'org.update_billing')
  await recordFounderCallClick(c, body.orgId!, attemptId)
  return c.json({ ok: true })
})

app.post('/cancel-offer/accept', middlewareAuth, async (c) => {
  const body = await parseBody<CancelOfferBody>(c)
  const offerId = parseOfferId(body.offerId)
  if (!offerId)
    throw simpleError('invalid_offer_id', 'Missing offerId')
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  const result = await acceptCancelSaveOffer(c, ctx, offerId, parseCancelComment(body.comment))
  // Credits replace the plan: it ends at period end, so the attempt did cancel it.
  const attemptId = parseOfferId(body.attemptId)
  if (result.type === 'credits' && attemptId)
    await recordCancelAttemptCanceled(c, body.orgId!, attemptId)
  return c.json({ ...result, subscription: await getSubscriptionSummary(c, ctx) })
})

app.post('/cancel', middlewareAuth, async (c) => {
  const body = await parseBody<CancelBody>(c)
  const feedback = parseCancelFeedback(body.reason)
  const comment = parseCancelComment(body.comment)
  const offerId = parseOfferId(body.offerId)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  if (offerId)
    await declineCancelSaveOffer(c, ctx, offerId)
  const subscription = await scheduleSubscriptionCancel(c, ctx, feedback, comment)
  if (offerId)
    await completeCreditsOfferAfterCancel(c, ctx, offerId)
  const attemptId = parseOfferId(body.attemptId)
  if (attemptId)
    await recordCancelAttemptCanceled(c, body.orgId!, attemptId)
  return c.json({ subscription })
})

app.post('/resume', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json({ subscription: await resumeSubscription(c, ctx) })
})

app.post('/switch-to-yearly', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await switchSubscriptionToYearly(c, ctx))
})

app.post('/pause', middlewareAuth, async (c) => {
  const body = await parseBody<PauseBody>(c)
  const months = parsePauseMonths(body.months)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json({ subscription: await pauseSubscription(c, ctx, months) })
})

app.post('/downgrade', middlewareAuth, async (c) => {
  const body = await parseBody<DowngradeBody>(c)
  if (typeof body.targetProductId !== 'string' || !body.targetProductId)
    throw simpleError('invalid_target_plan', 'Missing targetProductId')
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await downgradeSubscription(c, ctx, body.targetProductId))
})

app.post('/pay-invoice', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await payOpenInvoice(c, ctx))
})

app.post('/invoice-payment-intent', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  const secret = await getOpenInvoicePaymentSecret(c, ctx)
  if (!secret)
    throw simpleError('no_open_invoice', 'No open invoice to pay')
  return c.json(secret)
})

app.post('/invoice-document', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { invoiceId?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_invoices')
  if (!await checkPermission(c, 'org.read_billing', { orgId: body.orgId }))
    throw simpleError('not_authorized', 'Not authorized')
  c.header('Cache-Control', 'private, no-store')
  return c.json(await getInvoiceDocument(ctx, body.invoiceId))
})

app.post('/invoice-email', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_billing')
  c.header('Cache-Control', 'private, no-store')
  return c.json(await getInvoiceEmailPreferences(c, body.orgId!, ctx))
})

app.post('/invoice-email/update', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { preferences?: unknown }>(c)
  await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await updateInvoiceEmailPreferences(c, body.orgId!, body.preferences))
})

app.post('/currency', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.read_billing')
  return c.json(await getBillingCurrencyState(c, ctx))
})

app.post('/currency/update', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { currency?: unknown, confirmedSubscription?: unknown, quoteId?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await changeBillingCurrency(c, ctx, body.currency, body.confirmedSubscription, body.quoteId))
})

app.post('/currency/preview', middlewareAuth, async (c) => {
  const body = await parseBody<OrgBody & { currency?: unknown }>(c)
  const ctx = await resolveBillingContext(c, body.orgId, 'org.update_billing')
  return c.json(await getCurrencyTransitionPreview(c, ctx, body.currency))
})
