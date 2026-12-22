import type { BillingAccount } from '../supabase/functions/_backend/utils/stripe_billing.ts'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import apiWorker from '../cloudflare_workers/api/index.ts'
import { app as eeApp } from '../supabase/functions/_backend/triggers/stripe_event.ts'
import { app as usApp } from '../supabase/functions/_backend/triggers/stripe_event_us.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

function parsePgTextArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value as string[]
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    if (!inner)
      return []
    return inner.split(',').map(part => part.replace(/^"|"$/g, ''))
  }
  return []
}

const mocks = vi.hoisted(() => ({
  table: vi.fn(),
  query: vi.fn(),
  getStripe: vi.fn(),
  invoicePayments: vi.fn(),
  openInvoice: vi.fn(),
  retrieve: vi.fn(),
  syncCountry: vi.fn(),
  ensureMetadata: vi.fn(),
  memberEmails: vi.fn(async () => ({ emails: ['owner@example.com', 'admin@example.com'], resolutionFailed: false })),
  orgUpdates: vi.fn(),
  fetch: vi.fn(),
  log: vi.fn(),
  queueInvoiceEmail: vi.fn(),
  purgeOrgPluginCaches: vi.fn(async () => true),
  purgePlanCacheForOrg: vi.fn(async () => undefined),
  purgeOnPremCacheForOrg: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/cloudflare_cache_purge.ts', () => ({
  purgePlanCacheForOrg: mocks.purgePlanCacheForOrg,
  purgeOnPremCacheForOrg: mocks.purgeOnPremCacheForOrg,
}))
vi.mock('../supabase/functions/_backend/utils/org_plugin_cache_purge.ts', () => ({ purgeOrgPluginCaches: mocks.purgeOrgPluginCaches }))
vi.mock('../supabase/functions/_backend/utils/invoice_email.ts', () => ({ queueInvoiceEmail: mocks.queueInvoiceEmail }))

vi.mock('hono/adapter', async importOriginal => ({
  ...await importOriginal<typeof import('hono/adapter')>(),
  env: (c: { env: Record<string, string> }) => c.env,
}))
vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({ syncBillingProfile: (c: unknown, ctx: { customerId: string }) => mocks.syncCountry(c, ctx.customerId) }))
vi.mock('../supabase/functions/_backend/utils/stripe.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>(),
  getStripe: mocks.getStripe,
  syncStripeCustomerCountry: mocks.syncCountry,
  ensureCustomerMetadata: mocks.ensureMetadata,
  getLatestOpenSubscriptionInvoice: mocks.openInvoice,
}))
vi.mock('../supabase/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>(),
  closeClient: () => undefined,
  getPgClient: async () => {
    const client = mockPgClient((sql, params) => mocks.query(sql, params ? [...params] : []))
    return Object.assign(client, { connect: async () => Object.assign(mockPgClient((sql, params) => mocks.query(sql, params ? [...params] : [])), { release: vi.fn() }) })
  },
}))
// pg.ts is part of an import cycle, so modules loaded while it initializes keep the real
// getPgClient; route RLS-context queries to the same fake explicitly.
vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown, pgSession: unknown) => unknown) => run(mockPgClient((sql, params) => mocks.query(sql, params ? [...params] : [], 'rls')), null),
}))
vi.mock('../supabase/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/logging.ts')>(),
  cloudlog: mocks.log,
  cloudlogErr: mocks.log,
}))
vi.mock('../supabase/functions/_backend/utils/org_email_notifications.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/org_email_notifications.ts')>(),
  getOrgAdminMemberEmailsForTags: mocks.memberEmails,
}))

const stripe = new Stripe('sk_test_synthetic')
const org = {
  id: '11111111-1111-4111-8111-111111111111',
  management_email: 'billing@example.com',
  created_by: '22222222-2222-4222-8222-222222222222',
  name: 'Synthetic organization',
  customer_id: 'cus_synthetic_trial',
  signup_plugin: null,
}

function fullStripeInfoRow(overrides: Record<string, unknown> = {}) {
  return {
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2025-01-01T00:00:00.000Z',
    subscription_id: null,
    customer_id: org.customer_id,
    status: null,
    product_id: '',
    trial_at: '2025-01-01T00:00:00.000Z',
    price_id: null,
    is_good_plan: null,
    plan_usage: null,
    subscription_anchor_start: '2025-01-01T00:00:00.000Z',
    subscription_anchor_end: '2025-02-01T00:00:00.000Z',
    canceled_at: null,
    mau_exceeded: null,
    storage_exceeded: null,
    bandwidth_exceeded: null,
    id: 1,
    plan_calculated_at: null,
    build_time_exceeded: null,
    upgraded_at: null,
    paid_at: null,
    customer_country: null,
    last_stripe_event_at: null,
    past_due_at: null,
    churn_reason: null,
    is_above_plan: null,
    extra_mau: 0,
    billing_account: 'ee',
    billing_address: null,
    billing_currency: null,
    terminal_time_exceeded: null,
    dunning_emails: [],
    ...overrides,
  }
}

function environment(): Record<string, string> {
  return {
    STRIPE_SECRET_KEY: 'sk_test_synthetic_ee',
    STRIPE_SECRET_KEY_US: 'sk_test_synthetic_us',
    STRIPE_WEBHOOK_SECRET: 'whsec_synthetic_ee',
    STRIPE_WEBHOOK_SECRET_US: 'whsec_synthetic_us',
    BENTO_PUBLISHABLE_KEY: 'synthetic_publishable',
    BENTO_SECRET_KEY: 'synthetic_secret',
    BENTO_SITE_UUID: 'synthetic_site',
    WEBAPP_URL: 'https://console.example.com',
  }
}

function customerEvent(type: 'customer.created' | 'customer.updated' = 'customer.created') {
  return {
    id: 'evt_synthetic_trial',
    object: 'event',
    type,
    created: 1_760_000_000,
    data: {
      object: {
        id: org.customer_id,
        object: 'customer',
        created: 1_760_000_000,
        email: ' Billing@Example.com ',
        metadata: { org_id: org.id },
      },
    },
  }
}

function database(
  account: BillingAccount,
  linked = true,
  storedAccount: BillingAccount = account,
  payment?: {
    status: string
    subscription_id: string
    paid_at: string | null
    past_due_at?: string | null
    last_stripe_event_at?: string | null
    dunning_emails?: string[]
    cached_dunning_emails?: string[]
    cached_status?: string
    cached_past_due_at?: string | null
    cached_subscription_id?: string
    cached_extra_mau?: number
    product_id?: string
    price_id?: string
    extra_mau?: number
  },
) {
  const processedEvents = new Map<string, string>()
  mocks.query.mockImplementation(async (text: string, values: unknown[] = [], via?: 'rls') => {
    const table = /(?:FROM|UPDATE|INTO)\s+public\.(\w+)/.exec(text)?.[1]
    if (!table)
      return { rows: [] }
    mocks.table(table)
    let rows: unknown[] = []
    if (table === 'orgs' && text.includes('UPDATE')) {
      mocks.orgUpdates({ management_email: values[0] })
      rows = [{ id: org.id }]
    }
    else if (table === 'orgs') {
      if (text.includes('has_usage_credits'))
        rows = linked ? [{ has_usage_credits: true }] : []
      else
        rows = linked ? [org] : []
    }
    else if (table === 'stripe_info' && text.includes(') reylo_query') && !text.includes('SELECT *')) {
      // The lean stripe_info lookup: getBillingAccountForCustomer reads it through withRlsContext; the
      // Bento plan-tag sync reads it on the admin connection, where these fixtures store no plan ids.
      rows = via === 'rls' ? [{ billing_account: storedAccount }] : []
    }
    else if (table === 'stripe_info' && text.includes('SELECT *')) {
      const merged = fullStripeInfoRow({
        customer_id: org.customer_id,
        billing_account: storedAccount,
        subscription_id: payment?.cached_subscription_id ?? payment?.subscription_id ?? null,
        status: payment?.cached_status ?? payment?.status ?? null,
        paid_at: payment?.paid_at ?? null,
        past_due_at: payment?.cached_past_due_at !== undefined ? payment.cached_past_due_at : (payment?.past_due_at ?? null),
        last_stripe_event_at: payment?.last_stripe_event_at ?? null,
        dunning_emails: payment?.cached_dunning_emails !== undefined ? payment.cached_dunning_emails : (payment?.dunning_emails ?? []),
        product_id: payment?.product_id ?? '',
        price_id: payment?.price_id ?? null,
        extra_mau: payment?.cached_extra_mau !== undefined ? payment.cached_extra_mau : (payment?.extra_mau ?? 0),
      })
      rows = [merged]
    }
    else if (table === 'stripe_info' && text.includes('SET past_due_at = CASE') && payment) {
      const eventOccurredAtIso = String(values[0])
      const subscriptionId = String(values[2])
      const eventOccurredAtMs = new Date(eventOccurredAtIso).getTime()
      const needsRecoveryValidation = Boolean(values[3])
      const pastDueMs = payment.past_due_at ? new Date(payment.past_due_at).getTime() : null
      if (payment.subscription_id === subscriptionId && payment.status === 'failed') {
        rows = [{ status: 'failed', cleared_past_due: false }]
      }
      else if (
        payment.subscription_id === subscriptionId
        && payment.status === 'succeeded'
        && (pastDueMs === null || pastDueMs <= eventOccurredAtMs)
        && (needsRecoveryValidation || pastDueMs !== null)
      ) {
        let clearedPastDue = false
        if (pastDueMs !== null && pastDueMs <= eventOccurredAtMs) {
          clearedPastDue = true
          payment.past_due_at = null
          const storedMs = payment.last_stripe_event_at ? new Date(payment.last_stripe_event_at).getTime() : -Infinity
          if (eventOccurredAtMs > storedMs)
            payment.last_stripe_event_at = eventOccurredAtIso
        }
        rows = [{ status: 'succeeded', cleared_past_due: clearedPastDue }]
      }
      else {
        rows = []
      }
    }
    else if (table === 'stripe_info' && text.includes('FOR UPDATE')) {
      if (payment) {
        if (text.includes('subscription_anchor_end')) {
          rows = [{
            last_stripe_event_at: payment.last_stripe_event_at ?? null,
            past_due_at: payment.past_due_at ?? null,
            status: payment.status ?? null,
            paid_at: payment.paid_at ?? null,
            subscription_anchor_end: '2025-02-01T00:00:00.000Z',
            subscription_id: payment.subscription_id ?? null,
          }]
        }
        else {
          rows = [{
            last_stripe_event_at: payment.last_stripe_event_at ?? null,
            past_due_at: payment.past_due_at ?? null,
            status: payment.status ?? null,
            subscription_id: payment.subscription_id ?? null,
            price_id: payment.price_id ?? null,
            paid_at: payment.paid_at ?? null,
          }]
        }
      }
      else {
        rows = []
      }
    }
    else if (table === 'stripe_info' && text.includes('RETURNING dunning_emails') && payment) {
      rows = (payment.dunning_emails?.length ?? 0) > 0 ? [{ dunning_emails: [...payment.dunning_emails!] }] : []
    }
    else if (table === 'stripe_info' && text.includes('SET dunning_emails =') && payment) {
      const next = parsePgTextArray(values[0])
      if (text.includes('NOT (e = ANY($1::text[]))')) {
        const removed = new Set(next)
        payment.dunning_emails = (payment.dunning_emails ?? []).filter(email => !removed.has(email))
      }
      else {
        payment.dunning_emails = Array.from(new Set([...(payment.dunning_emails ?? []), ...next])).sort()
      }
    }
    else if (table === 'stripe_info' && text.includes("SET status = 'succeeded'") && payment) {
      payment.status = 'succeeded'
      payment.paid_at ??= String(values[0])
      if (text.includes('past_due_at = NULL'))
        payment.past_due_at = null
    }
    else if (table === 'stripe_info' && text.includes('SET past_due_at = NULL') && payment) {
      payment.past_due_at = null
    }
    else if (table === 'processed_stripe_events' && text.includes('INSERT INTO')) {
      const eventId = String(values[0])
      const customerId = String(values[1])
      if (processedEvents.has(eventId))
        return { rows: [], rowCount: 0 }
      processedEvents.set(eventId, customerId)
      return { rows: [{ ok: 1 }], rowCount: 1 }
    }
    else if (table === 'processed_stripe_events' && text.includes('RETURNING event_id')) {
      const eventId = String(values[0])
      const customerId = String(values[1])
      rows = processedEvents.get(eventId) === customerId ? [{ event_id: eventId }] : []
    }
    else if (table === 'stripe_info' && text.includes('UPDATE public.stripe_info') && text.includes('"extra_mau"') && payment) {
      const setClause = text.split('SET ')[1]?.split(' WHERE ')[0] ?? ''
      for (const assignment of setClause.split(',')) {
        const match = /"(\w+)"\s*=\s*\$(\d+)/.exec(assignment)
        if (!match)
          continue
        const [, column, indexText] = match
        const value = values[Number(indexText) - 1]
        if (column === 'extra_mau')
          payment.extra_mau = Number(value)
        else if (column === 'past_due_at')
          payment.past_due_at = value === null ? null : String(value)
        else if (column === 'last_stripe_event_at')
          payment.last_stripe_event_at = String(value)
        else if (column === 'status')
          payment.status = String(value)
      }
      return { rows: [], rowCount: 1 }
    }
    return { rows: text.includes('to_json(q.*)') ? rows.map(row => ({ row })) : rows }
  })
}

async function deliver(
  account: BillingAccount,
  event: unknown = customerEvent(),
  options: { env?: Record<string, string>, signature?: string | null, worker?: boolean } = {},
) {
  const body = JSON.stringify(event)
  const env = options.env ?? environment()
  const secret = account === 'ee' ? env.STRIPE_WEBHOOK_SECRET : env.STRIPE_WEBHOOK_SECRET_US
  const signature = options.signature === undefined
    ? stripe.webhooks.generateTestHeaderString({ payload: body, secret })
    : options.signature
  const headers = new Headers({ 'content-type': 'application/json' })
  if (signature !== null)
    headers.set('stripe-signature', signature)
  const path = options.worker ? `/triggers/stripe_event${account === 'us' ? '_us' : ''}/` : '/'
  const request = new Request(`https://api.example.com${path}`, { method: 'POST', headers, body })
  return options.worker
    ? apiWorker.fetch(request, env as never)
    : (account === 'ee' ? eeApp : usApp).fetch(request, env as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.queueInvoiceEmail.mockResolvedValue(undefined)
  mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))
  vi.stubGlobal('fetch', mocks.fetch)
  mocks.retrieve.mockResolvedValue({ id: org.customer_id, object: 'customer', email: org.management_email })
  mocks.invoicePayments.mockResolvedValue({ data: [{ invoice: { id: 'in_synthetic', billing_reason: 'subscription_cycle', status: 'draft' } }] })
  mocks.openInvoice.mockResolvedValue({ amount_due: 9900, currency: 'usd', attempt_count: 1, next_payment_attempt: null })
  mocks.getStripe.mockReturnValue({ webhooks: stripe.webhooks, subscriptions: { retrieve: vi.fn(async (id: string) => ({ id, metadata: {} })) }, customers: { retrieve: mocks.retrieve }, invoicePayments: { list: mocks.invoicePayments } })
  database('ee')
})
afterEach(() => vi.unstubAllGlobals())

function chargeEvent(type: 'charge.failed' | 'charge.succeeded' = 'charge.failed') {
  return {
    id: 'evt_synthetic_charge',
    object: 'event',
    type,
    created: 1_760_000_000,
    data: { object: {
      id: 'ch_synthetic',
      object: 'charge',
      customer: org.customer_id,
      payment_intent: 'pi_synthetic',
    } },
  }
}

describe.each(['ee', 'us'] as const)('%s billing notifications', (account) => {
  beforeEach(() => database(account))

  it.each(['invoice.paid', 'invoice.payment_succeeded'])('commits paid access before retrying a failed email enqueue for %s', async (type) => {
    const payment = { status: 'created', subscription_id: 'sub_synthetic_invoice', paid_at: null as string | null }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_invoice', object: 'event', type, created: 1_760_000_000,
      data: { object: {
        id: 'in_synthetic', object: 'invoice', customer: org.customer_id,
        number: 'EXAMPLE-01', status: 'paid', amount_paid: 9900,
        parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
      } },
    }
    const env = { ...environment(), BENTO_SECRET_KEY: '' }
    mocks.queueInvoiceEmail.mockImplementationOnce(async () => {
      expect(payment.status).toBe('succeeded')
      expect(mocks.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true)
      throw new Error('Invoice email outbox temporarily unavailable')
    })
    expect((await deliver(account, event, { env })).status).toBeGreaterThanOrEqual(500)
    expect(payment.status).toBe('succeeded')
    expect(payment.paid_at).toBe(new Date(event.created * 1000).toISOString())
    expect(mocks.queueInvoiceEmail).toHaveBeenCalledOnce()
    expect((await deliver(account, event, { env })).status).toBe(200)
    expect(mocks.queueInvoiceEmail).toHaveBeenCalledTimes(2)
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes("SET status = 'succeeded'"))).toHaveLength(1)
  })

  it.each([true, false])('checks the durable trial route after org deletion (matching account %s)', async (matches) => {
    const attemptId = '33333333-3333-4333-8333-333333333333'
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: attemptId }
    const cancel = vi.fn(async () => ({}))
    Object.assign(mocks.getStripe.getMockImplementation()!(), {
      subscriptionSchedules: { list: async () => ({ data: [{ id: 'late', status: 'not_started', metadata }] }), cancel },
    })
    mocks.invoicePayments.mockResolvedValue({ data: [{ invoice: {
      id: 'in_late', customer: org.customer_id, billing_reason: 'subscription_create',
      parent: { subscription_details: { subscription: 'sub_late', metadata } },
    } }] })
    const stored = matches ? account : account === 'us' ? 'ee' : 'us'
    mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('$3::text AS billing_account')) {
        expect(params).toEqual([attemptId, org.customer_id, account])
        return { rows: params[2] === stored ? [{ found: 1 }] : [] }
      }
      return { rows: sql.includes('UPDATE public.trial_activation_receipts') ? [{ found: 1 }] : [] }
    })
    const response = await deliver(account, chargeEvent())
    expect(response.status).toBe(matches ? 200 : 500)
    expect(cancel).toHaveBeenCalledTimes(matches ? 1 : 0)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('UPDATE public.trial_activation_receipts'))).toBe(matches)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('FROM public.orgs') || sql.includes('SELECT *\nFROM public.stripe_info'))).toBe(false)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([false, true])('checks trial commitment before charge failure recovery (committed %s)', async (committed) => {
    const attemptId = '33333333-3333-4333-8333-333333333333'
    const cards = vi.fn(async () => ({ data: [] }))
    const metadata = { capgo_trial_plan: 'true', trial_activation_id: attemptId }
    const schedules = vi.fn(async () => ({ data: [{ id: 'sched_trial', status: 'canceled', metadata, subscription: 'sub_trial' }] }))
    Object.assign(mocks.getStripe.getMockImplementation()!(), {
      paymentMethods: { list: cards },
      subscriptionSchedules: { list: schedules },
      subscriptions: { retrieve: async () => ({ status: 'canceled', metadata }) },
      invoices: { list: async () => ({ data: [] }) },
    })
    const query = mocks.query.getMockImplementation()!
    mocks.query.mockImplementation(async (sql: string, params: unknown[]) => sql.includes('trial_activation_receipts')
      ? { rows: committed !== /NOT (?:t\.)?committed/.test(sql) ? [{ found: 1 }] : [] }
      : query(sql, params))
    mocks.invoicePayments.mockResolvedValue({ data: [{ invoice: {
      id: 'in_trial', customer: org.customer_id, billing_reason: 'subscription_create', status: 'open',
      parent: { subscription_details: { subscription: 'sub_trial', metadata: { capgo_trial_plan: 'true', trial_activation_id: attemptId } } },
    } }] })
    const response = await deliver(account, chargeEvent())
    expect(response.status).toBe(200)
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE public.stripe_info SET'))).toBe(committed)
    expect(schedules).toHaveBeenCalledTimes(committed ? 0 : 1)
    expect(cards).toHaveBeenCalledTimes(committed ? 1 : 0)
    expect(mocks.fetch.mock.calls.length > 0).toBe(committed)
    expect(mocks.openInvoice.mock.calls.length > 0).toBe(committed)
  })

  it('alerts every billing recipient even when the org has usage credits', async () => {
    const response = await deliver(account, chargeEvent())
    expect(response.status).toBe(200)
    const events = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(events.map(event => event.email).sort()).toEqual(['admin@example.com', 'billing@example.com', 'owner@example.com'])
    expect(events.every(event => event.type === 'org:failed_payment')).toBe(true)
    expect(events[0].details).toMatchObject({
      billing_url: `https://console.example.com/settings/organization/billing?oid=${org.id}`,
      org_id: org.id,
      billing_account: account,
      stripe_event_id: 'evt_synthetic_charge',
      amount: 99,
      currency: 'usd',
    })
    expect(mocks.openInvoice).toHaveBeenCalledWith(expect.anything(), org.customer_id, account)
    expect(mocks.getStripe.mock.calls.every(([, selected]) => selected === account)).toBe(true)
  })

  it.each([
    ['HTTP failure', () => new Response('', { status: 503 })],
    ['rejected event', () => Response.json({ results: 0, failed: 1 })],
    ['ambiguous response', () => Response.json({})],
    ['network failure', () => { throw new Error('network failure') }],
  ])('fails the webhook on %s so Stripe retries', async (_label, result) => {
    mocks.fetch.mockImplementation(async () => result())
    expect((await deliver(account, chargeEvent())).status).toBe(503)
    expect(mocks.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE public.stripe_info SET'))).toBe(true)
    expect(mocks.log).not.toHaveBeenCalledWith(expect.objectContaining({ message: 'trackBillingBentoEvent' }))
  })

  it('does not report success when only some recipients were accepted', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ results: 0, failed: 1 }))
    expect((await deliver(account, chargeEvent())).status).toBe(503)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
  })

  it('accepts a retry once Bento recovers', async () => {
    mocks.fetch.mockImplementation(async () => Response.json({ results: 0, failed: 1 }))
    expect((await deliver(account, chargeEvent())).status).toBe(503)
    mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))
    expect((await deliver(account, chargeEvent())).status).toBe(200)
  })

  it('does not end subscription dunning after a credit purchase', async () => {
    mocks.invoicePayments.mockResolvedValue({ data: [] })
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('still ends dunning after a subscription charge succeeds', async () => {
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    expect(mocks.fetch).toHaveBeenCalledTimes(3)
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).events[0].type).toBe('org:charge_succeeded')
  })

  it('purges the plugin caches of the org after a subscription charge succeeds', async () => {
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    expect(mocks.purgeOrgPluginCaches).toHaveBeenCalledTimes(1)
    expect(mocks.purgeOrgPluginCaches).toHaveBeenCalledWith(expect.anything(), org.id, expect.any(AbortSignal), 10_000)
  })

  it('logs incomplete org cache purges when a purge resolves to false', async () => {
    mocks.purgePlanCacheForOrg.mockResolvedValueOnce(false as any)
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Org cache purge incomplete after charge.succeeded',
      orgId: org.id,
      purge: 'plan',
    }))
  })

  it('does not purge the plugin caches after a credit purchase', async () => {
    mocks.invoicePayments.mockResolvedValue({ data: [] })
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    expect(mocks.purgeOrgPluginCaches).not.toHaveBeenCalled()
  })

  it('still ignores failed credit purchases', async () => {
    mocks.invoicePayments.mockResolvedValue({ data: [] })
    expect((await deliver(account, chargeEvent())).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('tracks enrolled dunning emails and exits dunning for changed emails and removed members on charge.succeeded', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_dunning',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)

    // Initial failure enrolls billing@, owner@, and admin@.
    expect((await deliver(account, chargeEvent('charge.failed'))).status).toBe(200)
    expect(payment.dunning_emails).toEqual(['admin@example.com', 'billing@example.com', 'owner@example.com'])

    // Before payment succeeds, org/user emails change and admin@ is removed.
    mocks.fetch.mockClear()
    mocks.memberEmails.mockResolvedValueOnce({ emails: ['new-owner@example.com'], resolutionFailed: false })
    mocks.retrieve.mockResolvedValueOnce({ id: org.customer_id, object: 'customer', email: 'new-billing@example.com' })
    mocks.invoicePayments.mockResolvedValueOnce({
      data: [{
        invoice: {
          id: 'in_synthetic',
          billing_reason: 'subscription_cycle',
          status: 'paid',
          customer_email: 'old-invoice@example.com',
        },
      }],
    })

    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(event => event.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(event => event.email).sort()).toEqual([
      'admin@example.com',
      'billing@example.com',
      'new-billing@example.com',
      'new-owner@example.com',
      'old-invoice@example.com',
      'owner@example.com',
    ])
    expect(payment.dunning_emails).toEqual([])
  })

  it('reads live dunning_emails via write-returning query even when SELECT * returned a stale cached snapshot', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_hyperdrive_cache',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: ['removed-admin@example.com'],
      cached_dunning_emails: [] as string[],
    }
    database(account, true, account, payment)

    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(event => event.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(event => event.email)).toContain('removed-admin@example.com')
    expect(payment.dunning_emails).toEqual([])
  })

  it('does not re-send to stale cached dunning_emails that were already cleared in the live row', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_cleared_cache',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: [] as string[],
      cached_dunning_emails: ['already-cleared@example.com'],
    }
    database(account, true, account, payment)

    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    const sentEmails = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events).map(event => event.email)
    expect(sentEmails).not.toContain('already-cleared@example.com')
  })

  it('fails the webhook so Stripe retries if clearing dunning_emails fails after Bento acceptance', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_clear_err',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)
    const baseImpl = mocks.query.getMockImplementation()!
    mocks.query.mockImplementation(async (text: string, values?: unknown[]) => {
      if (text.includes('NOT (e = ANY($1::text[]))'))
        throw new Error('temporary db error during cleanup')
      return baseImpl(text, values)
    })

    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBeGreaterThanOrEqual(500)
    expect(payment.dunning_emails).toEqual(['former-email@example.com'])
  })

  it('keeps dunning_emails when Bento rejects org:charge_succeeded so a retry still clears them', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_dunning',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)

    mocks.fetch.mockResolvedValueOnce(Response.json({ results: 0, failed: 1 }))
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(503)
    expect(payment.dunning_emails).toEqual(['former-email@example.com'])

    mocks.fetch.mockClear()
    mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(200)
    const sentEmails = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events).map(event => event.email)
    expect(sentEmails).toContain('former-email@example.com')
    expect(payment.dunning_emails).toEqual([])
  })

  it('still schedules cache purges when Bento rejects org:charge_succeeded on charge.succeeded', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_dunning',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)

    mocks.fetch.mockResolvedValueOnce(Response.json({ results: 0, failed: 1 }))
    expect((await deliver(account, chargeEvent('charge.succeeded'))).status).toBe(503)
    expect(mocks.purgePlanCacheForOrg).toHaveBeenCalledTimes(1)
    expect(mocks.purgePlanCacheForOrg).toHaveBeenCalledWith(expect.anything(), org.id, expect.any(AbortSignal))
    expect(mocks.purgeOnPremCacheForOrg).toHaveBeenCalledTimes(1)
    expect(mocks.purgeOnPremCacheForOrg).toHaveBeenCalledWith(expect.anything(), org.id, expect.any(AbortSignal))
    expect(mocks.purgeOrgPluginCaches).toHaveBeenCalledTimes(1)
    expect(mocks.purgeOrgPluginCaches).toHaveBeenCalledWith(expect.anything(), org.id, expect.any(AbortSignal), 10_000)
    const [, , planSignal] = mocks.purgePlanCacheForOrg.mock.calls[0] as unknown as [unknown, string, AbortSignal]
    const [, , onPremSignal] = mocks.purgeOnPremCacheForOrg.mock.calls[0] as unknown as [unknown, string, AbortSignal]
    // One shared deadline bounds both Cloudflare purge requests so recovery is never held by stalled purge I/O.
    expect(onPremSignal).toBe(planSignal)
    expect(planSignal.aborted).toBe(false)
  })

  it('still emits dunning recovery when cache purges fail during inline background execution', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_purge_fail',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)

    mocks.purgePlanCacheForOrg.mockRejectedValueOnce(new Error('hyperdrive connection failed'))
    mocks.purgeOnPremCacheForOrg.mockRejectedValueOnce(new Error('hyperdrive connection failed'))

    const env = { ...environment(), CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true' }
    expect((await deliver(account, chargeEvent('charge.succeeded'), { env })).status).toBe(200)
    expect(mocks.purgePlanCacheForOrg).toHaveBeenCalledTimes(1)
    expect(mocks.fetch).toHaveBeenCalled()
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(event => event.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(event => event.email)).toContain('former-email@example.com')
    expect(payment.dunning_emails).toEqual([])
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Org cache purge failed after charge.succeeded',
      orgId: org.id,
    }))
  })

  it('logs every rejected purge and waits for slower sibling purges to settle', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_purge_settle',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)

    let pluginPurgeFinished = false
    mocks.purgePlanCacheForOrg.mockRejectedValueOnce(new Error('plan purge failed'))
    mocks.purgeOnPremCacheForOrg.mockRejectedValueOnce(new Error('on-prem purge failed'))
    mocks.purgeOrgPluginCaches.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      pluginPurgeFinished = true
      return true
    })

    const env = { ...environment(), CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true' }
    expect((await deliver(account, chargeEvent('charge.succeeded'), { env })).status).toBe(200)
    expect(pluginPurgeFinished).toBe(true)
    const purgeLogs = mocks.log.mock.calls.filter(([entry]) => entry?.message === 'Org cache purge failed after charge.succeeded')
    expect(purgeLogs).toHaveLength(2)
  })

  it('still propagates Bento failures from dunning recovery when cache purges fail inline', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_purge_fail_bento',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['former-email@example.com'],
    }
    database(account, true, account, payment)

    mocks.purgePlanCacheForOrg.mockRejectedValueOnce(new Error('hyperdrive connection failed'))
    mocks.fetch.mockResolvedValueOnce(Response.json({ results: 0, failed: 1 }))

    const env = { ...environment(), CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true' }
    expect((await deliver(account, chargeEvent('charge.succeeded'), { env })).status).toBe(503)
    expect(mocks.fetch).toHaveBeenCalled()
    expect(payment.dunning_emails).toEqual(['former-email@example.com'])
  })

  it('exits dunning on invoice.paid when a past-due invoice is settled without a card charge', async () => {
    const payment = {
      status: 'failed',
      subscription_id: 'sub_synthetic_credit_settle',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2026-02-01T00:00:00.000Z' as string | null,
      dunning_emails: ['old-email@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_invoice_credit',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_credit',
          object: 'invoice',
          customer: org.customer_id,
          customer_email: 'snapshot-email@example.com',
          number: 'EXAMPLE-02',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.status).toBe('succeeded')
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email).sort()).toEqual([
      'admin@example.com',
      'billing@example.com',
      'old-email@example.com',
      'owner@example.com',
      'snapshot-email@example.com',
    ])
  })

  it.each([
    ['normal on-time card renewal', { total: 9900, amount_paid: 9900, amount_paid_off_stripe: 0, collection_method: 'charge_automatically', billing_reason: 'subscription_cycle' }],
    ['$0 free trial start invoice', { total: 0, amount_paid: 0, amount_paid_off_stripe: 0, collection_method: 'charge_automatically', billing_reason: 'subscription_create' }],
  ])('does not duplicate org:charge_succeeded on invoice.paid for %s without active dunning', async (_label, invoiceOverrides) => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_active',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_invoice_normal',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_normal',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-03',
          status: 'paid',
          ...invoiceOverrides,
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['out-of-band payment', { total: 9900, amount_paid: 9900, amount_paid_off_stripe: 9900, collection_method: 'charge_automatically' }],
    ['transfer-only bank invoice', { total: 9900, amount_paid: 9900, amount_paid_off_stripe: 0, collection_method: 'send_invoice', payment_settings: { payment_method_types: ['customer_balance'] } }],
  ])('emits org:charge_succeeded once on invoice.paid for %s even after past_due_at was cleared', async (_label, invoiceOverrides) => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_non_card',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_invoice_non_card',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_non_card',
          object: 'invoice',
          customer: org.customer_id,
          customer_email: 'legacy-billing@example.com',
          number: 'EXAMPLE-04',
          status: 'paid',
          billing_reason: 'subscription_cycle',
          ...invoiceOverrides,
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email).sort()).toEqual([
      'admin@example.com',
      'billing@example.com',
      'legacy-billing@example.com',
      'owner@example.com',
    ])

    // invoice.payment_succeeded before or after invoice.paid must not duplicate recovery.
    mocks.fetch.mockClear()
    expect((await deliver(account, { ...event, id: 'evt_synthetic_invoice_non_card_2', type: 'invoice.payment_succeeded' })).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('does not emit org:charge_succeeded on invoice.paid for a card-eligible send_invoice invoice', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_send_invoice_card',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_send_invoice_card',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_send_invoice_card',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04B',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'send_invoice',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('does not clear past_due_at or exit dunning when an ignored self-serve bank-transfer invoice settles on a non-bank-transfer subscription', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_ignored_bank_transfer',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['still-dunning@example.com'],
    }
    database(account, true, account, payment)
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: {
        retrieve: vi.fn(async () => ({
          id: payment.subscription_id,
          metadata: {},
          items: { data: [] },
        })),
      },
    })
    const event = {
      id: 'evt_synthetic_ignored_bank_transfer',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_ignored_bank_transfer',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04D',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'send_invoice',
          billing_reason: 'subscription_cycle',
          metadata: { capgo_bank_transfer: '1' },
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.past_due_at).toBe('2025-10-01T00:00:00.000Z')
    expect(payment.dunning_emails).toEqual(['still-dunning@example.com'])
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('does not clear past_due_at or exit dunning when an old self-serve bank-transfer invoice for a previous plan hits sync-only', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_old_plan_bank_transfer',
      product_id: 'prod_plan_b',
      price_id: 'price_plan_b',
      extra_mau: 0,
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['still-dunning-plan-b@example.com'],
    }
    database(account, true, account, payment)
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: {
        retrieve: vi.fn(async () => ({
          id: payment.subscription_id,
          metadata: { capgo_bank_transfer: '1' },
          items: {
            data: [{
              quantity: 1,
              plan: { id: 'price_plan_b', product: 'prod_plan_b', usage_type: 'licensed' },
              price: { id: 'price_plan_b', product: 'prod_plan_b', metadata: {} },
            }],
          },
        })),
      },
      invoices: {
        listLineItems: vi.fn(async () => ({
          data: [{
            amount: 9900,
            quantity: 1,
            pricing: { price_details: { price: 'price_plan_a' } },
            parent: { subscription_item_details: { proration: false } },
          }],
          has_more: false,
        })),
      },
    })
    const event = {
      id: 'evt_synthetic_old_plan_bank_transfer',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_old_plan_bank_transfer',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04E',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'send_invoice',
          billing_reason: 'subscription_cycle',
          metadata: { capgo_bank_transfer: '1' },
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
          lines: {
            data: [{
              amount: 9900,
              quantity: 1,
              pricing: { price_details: { price: 'price_plan_a' } },
              parent: { subscription_item_details: { proration: false } },
            }],
            has_more: false,
          },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('FROM public.stripe_info\n) reylo_query'))).toBe(true)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('SET past_due_at = CASE'))).toBe(false)
    expect(payment.past_due_at).toBe('2025-10-01T00:00:00.000Z')
    expect(payment.dunning_emails).toEqual(['still-dunning-plan-b@example.com'])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events ?? [])
    expect(sentEvents.some(e => e.type === 'org:charge_succeeded')).toBe(false)
  })

  it('keeps committed extra-MAU bank-transfer upgrades eligible for dunning recovery retries after a Bento 503', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_extra_mau_retry',
      product_id: 'prod_year',
      price_id: 'price_year',
      extra_mau: 0,
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['extra-mau-retry@example.com'],
    }
    database(account, true, account, payment)
    const extraLine = {
      amount: 6000,
      quantity: 2,
      pricing: { price_details: { price: 'price_extra' } },
      parent: { subscription_item_details: { proration: true } },
    }
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: {
        retrieve: vi.fn(async () => ({
          id: payment.subscription_id,
          metadata: { capgo_bank_transfer: '1' },
          items: {
            data: [
              {
                quantity: 1,
                plan: { id: 'price_year', product: 'prod_year', usage_type: 'licensed' },
                price: { id: 'price_year', product: 'prod_year', metadata: {} },
              },
              {
                quantity: 2,
                plan: { id: 'price_extra', product: 'prod_extra', usage_type: 'licensed' },
                price: { id: 'price_extra', product: 'prod_extra', metadata: { capgo_kind: 'extra_mau' } },
              },
            ],
          },
        })),
      },
      invoices: {
        listLineItems: vi.fn(async () => ({
          data: [extraLine],
          has_more: false,
        })),
      },
    })
    const event = {
      id: 'evt_synthetic_extra_mau_retry',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_extra_mau_retry',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04F',
          status: 'paid',
          total: 6000,
          amount_paid: 6000,
          amount_paid_off_stripe: 0,
          collection_method: 'send_invoice',
          billing_reason: 'subscription_update',
          metadata: { capgo_bank_transfer: '1' },
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
          lines: {
            data: [extraLine],
            has_more: false,
          },
        },
      },
    }

    // First delivery commits extra_mau = 2000 and fails when Bento rejects org:charge_succeeded.
    mocks.fetch.mockImplementation(async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}'))
      if (payload.events?.some((e: { type?: string }) => e.type === 'org:charge_succeeded'))
        return Response.json({ results: 0, failed: 1 })
      return Response.json({ results: 1, failed: 0 })
    })
    expect((await deliver(account, event)).status).toBe(503)
    expect(payment.extra_mau).toBe(2000)
    expect(payment.dunning_emails).toEqual(['extra-mau-retry@example.com'])

    // Stripe retries after the write committed (extra_mau is now 2000 on the fresh snapshot).
    mocks.fetch.mockClear()
    mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))
    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events ?? [])
    const recoveryEmails = sentEvents.filter(e => e.type === 'org:charge_succeeded').map(e => e.email)
    expect(recoveryEmails).toContain('extra-mau-retry@example.com')
  })

  it('does not clear past_due_at or exit dunning when an older unpaid extra-only bank-transfer invoice is paid after past_due_at', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_old_extra_debt',
      product_id: 'prod_year',
      price_id: 'price_year',
      extra_mau: 2000,
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['unpaid-renewal@example.com'],
    }
    database(account, true, account, payment)
    const extraLine = {
      amount: 6000,
      quantity: 2,
      pricing: { price_details: { price: 'price_extra' } },
      parent: { subscription_item_details: { proration: true } },
    }
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: {
        retrieve: vi.fn(async () => ({
          id: payment.subscription_id,
          metadata: { capgo_bank_transfer: '1' },
          items: {
            data: [
              {
                quantity: 1,
                plan: { id: 'price_year', product: 'prod_year', usage_type: 'licensed' },
                price: { id: 'price_year', product: 'prod_year', metadata: {} },
              },
              {
                quantity: 2,
                plan: { id: 'price_extra', product: 'prod_extra', usage_type: 'licensed' },
                price: { id: 'price_extra', product: 'prod_extra', metadata: { capgo_kind: 'extra_mau' } },
              },
            ],
          },
        })),
      },
      invoices: {
        listLineItems: vi.fn(async () => ({
          data: [extraLine],
          has_more: false,
        })),
      },
    })
    const event = {
      id: 'evt_synthetic_old_extra_debt',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // 2025-10-09: after past_due_at (2025-10-01)
      data: {
        object: {
          id: 'in_synthetic_old_extra_debt',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04G',
          status: 'paid',
          total: 6000,
          amount_paid: 6000,
          amount_paid_off_stripe: 0,
          collection_method: 'send_invoice',
          billing_reason: 'subscription_update',
          metadata: { capgo_bank_transfer: '1' },
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
          lines: {
            data: [extraLine],
            has_more: false,
          },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('SET past_due_at = CASE'))).toBe(false)
    expect(payment.past_due_at).toBe('2025-10-01T00:00:00.000Z')
    expect(payment.dunning_emails).toEqual(['unpaid-renewal@example.com'])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events ?? [])
    expect(sentEvents.some(e => e.type === 'org:charge_succeeded')).toBe(false)
  })

  it('recovers dunning on paired invoice.paid even when a newer subscription update makes the stale-cache plan write return stale', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_paired_stale_write',
      product_id: 'prod_year',
      price_id: 'price_year',
      extra_mau: 0,
      cached_extra_mau: undefined as number | undefined,
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['paired-stale-write@example.com'],
    }
    database(account, true, account, payment)
    const extraLine = {
      amount: 6000,
      quantity: 2,
      pricing: { price_details: { price: 'price_extra' } },
      parent: { subscription_item_details: { proration: true } },
    }
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: {
        retrieve: vi.fn(async () => ({
          id: payment.subscription_id,
          metadata: { capgo_bank_transfer: '1' },
          items: {
            data: [
              {
                quantity: 1,
                plan: { id: 'price_year', product: 'prod_year', usage_type: 'licensed' },
                price: { id: 'price_year', product: 'prod_year', metadata: {} },
              },
              {
                quantity: 2,
                plan: { id: 'price_extra', product: 'prod_extra', usage_type: 'licensed' },
                price: { id: 'price_extra', product: 'prod_extra', metadata: { capgo_kind: 'extra_mau' } },
              },
            ],
          },
        })),
      },
      invoices: {
        listLineItems: vi.fn(async () => ({
          data: [extraLine],
          has_more: false,
        })),
      },
    })
    const invoiceObject = {
      id: 'in_synthetic_paired_stale_write',
      object: 'invoice',
      customer: org.customer_id,
      number: 'EXAMPLE-04H',
      status: 'paid',
      total: 6000,
      amount_paid: 6000,
      amount_paid_off_stripe: 0,
      collection_method: 'send_invoice',
      billing_reason: 'subscription_update',
      metadata: { capgo_bank_transfer: '1' },
      parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
      lines: {
        data: [extraLine],
        has_more: false,
      },
    }

    // 1. invoice.payment_succeeded arrives first and commits extra_mau + committed-invoice ledger marker.
    expect((await deliver(account, {
      id: 'evt_synthetic_paired_ps',
      object: 'event',
      type: 'invoice.payment_succeeded',
      created: 1_760_000_000,
      data: { object: invoiceObject },
    })).status).toBe(200)
    expect(payment.extra_mau).toBe(2000)
    expect(payment.dunning_emails).toEqual(['paired-stale-write@example.com'])

    // 2. A newer active subscription.updated advances last_stripe_event_at while Hyperdrive still serves cached extra_mau = 0.
    payment.last_stripe_event_at = '2026-01-01T00:00:00.000Z'
    payment.cached_extra_mau = 0
    mocks.fetch.mockClear()

    // 3. Paired invoice.paid arrives: write returns 'stale', but committed-invoice marker authorizes recovery.
    expect((await deliver(account, {
      id: 'evt_synthetic_paired_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: { object: invoiceObject },
    })).status).toBe(200)
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events ?? [])
    const recoveryEmails = sentEvents.filter(e => e.type === 'org:charge_succeeded').map(e => e.email)
    expect(recoveryEmails).toContain('paired-stale-write@example.com')
  })

  it('keeps non-card invoice.paid recovery retryable after past_due_at was cleared on a Bento 503', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_marker_retry',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_marker_retry',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_marker_retry',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-04C',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    mocks.fetch.mockResolvedValueOnce(Response.json({ results: 0, failed: 1 }))
    expect((await deliver(account, event)).status).toBe(503)
    expect(payment.past_due_at).toBeNull()

    mocks.fetch.mockClear()
    mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))
    expect((await deliver(account, event)).status).toBe(200)
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.length).toBe(3)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
  })

  it('clears past_due_at and exits dunning on non-card invoice.paid when renewal is in past_due grace period (status=succeeded)', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_grace',
      paid_at: '2026-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['old-grace@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_grace_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_grace',
          object: 'invoice',
          customer: org.customer_id,
          customer_email: 'old-grace@example.com',
          number: 'EXAMPLE-05',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email)).toContain('old-grace@example.com')

    // Subsequent invoice.payment_succeeded sees no active dunning left and does not duplicate.
    mocks.fetch.mockClear()
    expect((await deliver(account, { ...event, id: 'evt_synthetic_grace_paid_2', type: 'invoice.payment_succeeded' })).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('clears a live past_due_at marker on a card invoice.paid even when cached SELECT * had past_due_at null, preserving a newer last_stripe_event_at watermark', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_card_dunning',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      cached_past_due_at: null as string | null,
      last_stripe_event_at: '2026-01-01T00:00:00.000Z' as string | null,
      dunning_emails: ['old-card@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_card_invoice_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // 2025-10-09: newer than past_due_at (2025-10-01), older than last_stripe_event_at (2026-01-01)
      data: {
        object: {
          id: 'in_synthetic_card',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-06',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    // invoice.paid clears live past_due_at via GREATEST watermark while leaving Bento org:charge_succeeded to charge.succeeded.
    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.past_due_at).toBeNull()
    expect(payment.last_stripe_event_at).toBe('2026-01-01T00:00:00.000Z')
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('GREATEST(COALESCE(last_stripe_event_at'))).toBe(true)
    expect(payment.dunning_emails).toEqual(['old-card@example.com'])
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('still exits dunning on delayed non-card invoice.paid after an active subscription.updated advanced last_stripe_event_at', async () => {
    const payment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_delayed_non_card',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      last_stripe_event_at: '2026-01-01T00:00:00.000Z' as string | null,
      dunning_emails: ['delayed-dunning@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_delayed_non_card_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // older than last_stripe_event_at, but no newer failure (past_due_at is null)
      data: {
        object: {
          id: 'in_synthetic_delayed_non_card',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-08',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email)).toContain('delayed-dunning@example.com')
    expect(payment.dunning_emails).toEqual([])
  })

  it.each([
    ['failed subscription with newer last_stripe_event_at', { status: 'failed', past_due_at: null, last_stripe_event_at: '2026-01-01T00:00:00.000Z' }],
    ['past_due grace period with newer past_due_at', { status: 'succeeded', past_due_at: '2026-01-01T00:00:00.000Z', last_stripe_event_at: '2026-01-01T00:00:00.000Z' }],
    ['canceled subscription', { status: 'canceled', past_due_at: null, last_stripe_event_at: '2025-01-01T00:00:00.000Z' }],
  ])('does not exit dunning when a stale or churned invoice.paid arrives for %s', async (_label, state) => {
    const payment = {
      ...state,
      subscription_id: 'sub_synthetic_stale',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      dunning_emails: ['active-dunning@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_stale_invoice_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // 2025-10-09, older than 2026-01-01
      data: {
        object: {
          id: 'in_synthetic_stale',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-07',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(payment.dunning_emails).toEqual(['active-dunning@example.com'])
    expect(payment.past_due_at).toBe(state.past_due_at)
  })

  it.each([
    ['live status moved to failed after invoice.paid', { status: 'failed', past_due_at: null, last_stripe_event_at: '2026-01-01T00:00:00.000Z' }],
    ['live row has newer past_due_at', { status: 'succeeded', past_due_at: '2026-01-01T00:00:00.000Z', last_stripe_event_at: '2026-01-01T00:00:00.000Z' }],
  ])('does not exit dunning on renewal fast path when cached SELECT * is stale and %s', async (_label, liveState) => {
    const payment = {
      ...liveState,
      cached_status: 'succeeded',
      cached_past_due_at: null as string | null,
      subscription_id: 'sub_synthetic_cached_stale',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      dunning_emails: ['live-dunning@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_cached_stale_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // 2025-10-09, older than 2026-01-01 failure
      data: {
        object: {
          id: 'in_synthetic_cached_stale',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-09',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(payment.status).toBe(liveState.status)
    expect(payment.dunning_emails).toEqual(['live-dunning@example.com'])
    expect(payment.past_due_at).toBe(liveState.past_due_at)
  })

  it('falls back to persistInvoicePayment and exits dunning when cached SELECT * says succeeded but live row is an earlier failed status', async () => {
    const payment = {
      status: 'failed',
      cached_status: 'succeeded',
      cached_past_due_at: null as string | null,
      subscription_id: 'sub_synthetic_cached_failed_recover',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['recovered-after-cache@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_cached_failed_recover',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000, // 2025-10-09, newer than 2025-10-01 failure
      data: {
        object: {
          id: 'in_synthetic_cached_failed_recover',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-10',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.status).toBe('succeeded')
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email)).toContain('recovered-after-cache@example.com')
  })

  it('still emits dunning recovery when cached SELECT * has a previous subscription_id but the live row matches the paid replacement subscription', async () => {
    const payment = {
      status: 'failed',
      subscription_id: 'sub_synthetic_replacement',
      cached_subscription_id: 'sub_synthetic_previous',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: ['replacement-sub@example.com'],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_replacement_sub_paid',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_replacement_sub',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-11',
          status: 'paid',
          total: 9900,
          amount_paid: 0,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.status).toBe('succeeded')
    expect(payment.past_due_at).toBeNull()
    expect(payment.dunning_emails).toEqual([])
    const sentEvents = mocks.fetch.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
    expect(sentEvents.every(e => e.type === 'org:charge_succeeded')).toBe(true)
    expect(sentEvents.map(e => e.email)).toContain('replacement-sub@example.com')
  })

  it('refreshes plan status when clearing past_due_at on invoice.paid but skips refresh on normal on-time card renewal', async () => {
    const recoveryPayment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_past_due_refresh',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, recoveryPayment)
    const pastDueCardInvoiceEvent = {
      id: 'evt_synthetic_card_past_due_refresh',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_card_past_due_refresh',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-12',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: recoveryPayment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, pastDueCardInvoiceEvent)).status).toBe(200)
    expect(recoveryPayment.past_due_at).toBeNull()
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('SET past_due_at = CASE') && sql.includes('build_time_exceeded = CASE'))).toBe(true)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('org_stats_refresh_state'))).toBe(true)

    const onTimePayment = {
      status: 'succeeded',
      subscription_id: 'sub_synthetic_ontime_renewal',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: null as string | null,
      last_stripe_event_at: '2025-10-01T00:00:00.000Z' as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, onTimePayment)
    mocks.query.mockClear()

    expect((await deliver(account, {
      ...pastDueCardInvoiceEvent,
      id: 'evt_synthetic_card_ontime_renewal',
      data: {
        object: {
          ...pastDueCardInvoiceEvent.data.object,
          parent: { type: 'subscription_details', subscription_details: { subscription: onTimePayment.subscription_id } },
        },
      },
    })).status).toBe(200)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('org_stats_refresh_state'))).toBe(false)
  })

  it('refreshes plan status and purges caches when already_succeeded clears live past_due_at', async () => {
    const payment = {
      status: 'succeeded',
      cached_status: 'created',
      subscription_id: 'sub_synthetic_already_succeeded_recovery',
      paid_at: '2025-01-01T00:00:00.000Z' as string | null,
      past_due_at: '2025-10-01T00:00:00.000Z' as string | null,
      last_stripe_event_at: '2026-01-01T00:00:00.000Z' as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, payment)
    const event = {
      id: 'evt_synthetic_already_succeeded_past_due',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          id: 'in_synthetic_already_succeeded_past_due',
          object: 'invoice',
          customer: org.customer_id,
          number: 'EXAMPLE-13',
          status: 'paid',
          total: 9900,
          amount_paid: 9900,
          amount_paid_off_stripe: 0,
          collection_method: 'charge_automatically',
          billing_reason: 'subscription_cycle',
          parent: { type: 'subscription_details', subscription_details: { subscription: payment.subscription_id } },
        },
      },
    }

    expect((await deliver(account, event)).status).toBe(200)
    expect(payment.past_due_at).toBeNull()
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('SET past_due_at = NULL') && sql.includes('build_time_exceeded = false'))).toBe(true)
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes('org_stats_refresh_state'))).toBe(true)
  })

  it('refreshes plan status in invoicePaid finally when applyBankTransferPlanAfterPayment throws, and refreshes only once when it succeeds', async () => {
    const extraLine = {
      amount: 6000,
      quantity: 2,
      pricing: { price_details: { price: 'price_extra' } },
      parent: { subscription_item_details: { proration: true } },
    }
    const baseInvoiceObject = {
      id: 'in_synthetic_bt_first',
      object: 'invoice',
      customer: org.customer_id,
      number: 'EXAMPLE-14',
      status: 'paid',
      total: 15900,
      amount_paid: 15900,
      amount_paid_off_stripe: 0,
      collection_method: 'send_invoice',
      billing_reason: 'subscription_create',
      metadata: { capgo_bank_transfer: '1' },
      lines: {
        data: [
          {
            amount: 9900,
            quantity: 1,
            pricing: { price_details: { price: 'price_year' } },
            parent: { subscription_item_details: { proration: false } },
          },
          extraLine,
        ],
        has_more: false,
      },
    }
    const makeSubscription = (subscriptionId: string) => ({
      id: subscriptionId,
      metadata: { capgo_bank_transfer: '1' },
      items: {
        data: [
          {
            quantity: 1,
            plan: { id: 'price_year', product: 'prod_year', usage_type: 'licensed' },
            price: { id: 'price_year', product: 'prod_year', metadata: {} },
          },
          {
            quantity: 2,
            plan: { id: 'price_extra', product: 'prod_extra', usage_type: 'licensed' },
            price: { id: 'price_extra', product: 'prod_extra', metadata: { capgo_kind: 'extra_mau' } },
          },
        ],
      },
    })

    // 1. applyBankTransferPlanAfterPayment throws after persistInvoicePayment commits -> webhook returns 500 AND finally still triggers refresh.
    const failingPayment = {
      status: 'created',
      subscription_id: 'sub_synthetic_bt_throw',
      product_id: 'prod_year',
      price_id: 'price_year',
      extra_mau: 0,
      paid_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, failingPayment)
    const retrieveThrow = vi.fn()
      .mockResolvedValueOnce(makeSubscription(failingPayment.subscription_id))
      .mockRejectedValueOnce(new Error('stripe subscription lookup temporary failure'))
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: { retrieve: retrieveThrow },
      invoices: { listLineItems: vi.fn(async () => ({ data: baseInvoiceObject.lines.data, has_more: false })) },
    })
    mocks.fetch.mockImplementation(async () => Response.json({ results: 1, failed: 0 }))

    expect((await deliver(account, {
      id: 'evt_synthetic_bt_throw',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          ...baseInvoiceObject,
          parent: { type: 'subscription_details', subscription_details: { subscription: failingPayment.subscription_id, metadata: {} } },
        },
      },
    })).status).toBe(500)
    expect(retrieveThrow).toHaveBeenCalledTimes(2)
    expect(failingPayment.status).toBe('succeeded')
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('queue_cron_stat_org_for_org'))).toHaveLength(1)

    // 2. applyBankTransferPlanAfterPayment refreshes once -> finally does not double-refresh.
    const succeedingPayment = {
      status: 'created',
      subscription_id: 'sub_synthetic_bt_once',
      product_id: 'prod_year',
      price_id: 'price_year',
      extra_mau: 0,
      paid_at: null as string | null,
      dunning_emails: [] as string[],
    }
    database(account, true, account, succeedingPayment)
    mocks.query.mockClear()
    const retrieveSuccess = vi.fn().mockResolvedValue(makeSubscription(succeedingPayment.subscription_id))
    mocks.getStripe.mockReturnValue({
      webhooks: stripe.webhooks,
      customers: { retrieve: mocks.retrieve },
      invoicePayments: { list: mocks.invoicePayments },
      subscriptions: { retrieve: retrieveSuccess },
      invoices: { listLineItems: vi.fn(async () => ({ data: baseInvoiceObject.lines.data, has_more: false })) },
    })

    expect((await deliver(account, {
      id: 'evt_synthetic_bt_once',
      object: 'event',
      type: 'invoice.paid',
      created: 1_760_000_000,
      data: {
        object: {
          ...baseInvoiceObject,
          id: 'in_synthetic_bt_once',
          parent: { type: 'subscription_details', subscription_details: { subscription: succeedingPayment.subscription_id, metadata: {} } },
        },
      },
    })).status).toBe(200)
    // One refreshOrgPlanStatusNow call runs one initial touch + one fallback queue touch/enqueue (not doubled by finally).
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('queue_cron_stat_org_for_org'))).toHaveLength(1)
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO public.org_stats_refresh_state'))).toHaveLength(2)
  })

  it.each(['void', 'uncollectible'] as const)('skips failed-payment dunning when the invoice is already %s', async (invoiceStatus) => {
    mocks.invoicePayments.mockResolvedValue({
      data: [{
        invoice: {
          id: 'in_synthetic_closed',
          billing_reason: 'subscription_cycle',
          status: invoiceStatus,
        },
      }],
    })
    expect((await deliver(account, chargeEvent('charge.failed'))).status).toBe(200)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})
