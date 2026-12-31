import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActiveSubscription, syncSubscriptionData } from '../backend/functions/_backend/utils/stripe.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

// Real Stripe SDK and real lookup code. Only api.stripe.com and the database are stubbed.
const state = vi.hoisted(() => ({
  account: 'ee' as 'ee' | 'us',
  writes: [] as string[],
  env: { STRIPE_SECRET_KEY: 'sk_test_ee', STRIPE_SECRET_KEY_US: 'sk_test_us' } as Record<string, string>,
}))

vi.mock('hono/adapter', async importOriginal => ({ ...await importOriginal<typeof import('hono/adapter')>(), env: () => state.env }))
vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/stripe_billing.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/stripe_billing.ts')>(),
  getBillingAccountForCustomer: async () => state.account,
}))
vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: { kind: 'service' },
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(mockPgClient(async (text, values) => {
    if (text.startsWith('UPDATE public.stripe_info')) {
      state.writes.push(JSON.stringify([text, values]))
      return { rowCount: 1 }
    }
    return { rows: [{ status: 'succeeded', past_due_at: null, subscription_id: null, subscription_anchor_end: null }] }
  })),
}))

const TRACKED = ['active', 'trialing', 'past_due'] as const
const STATUSES = [...TRACKED, 'incomplete', 'incomplete_expired', 'unpaid', 'paused', 'canceled'] as const
type Status = typeof STATUSES[number]
type Failure = '429' | '500' | 'network' | 'resource_missing'

const stripeStub = {
  // Newest first, as Stripe lists them.
  subscriptions: [] as { id: string, status: Status }[],
  requests: [] as string[],
  keys: new Set<string>(),
  // Fails every request from this list call on (1-based), for `times` requests.
  failure: null as null | { kind: Failure, fromList: number, times: number },
  lists: 0,
}

function subscription(id: string, status: Status) {
  return {
    id,
    object: 'subscription',
    status,
    cancel_at_period_end: false,
    latest_invoice: null,
    default_payment_method: null,
    metadata: {},
    items: { object: 'list', data: [{ id: 'si_1', plan: { usage_type: 'licensed' }, current_period_start: 1_700_000_000, current_period_end: 1_700_086_400, price: { id: 'price_1', product: 'prod_team' } }] },
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function missing(message: string) {
  return json({ error: { type: 'invalid_request_error', code: 'resource_missing', message } }, 404)
}

async function stripeFetch(input: string | URL | Request, init?: RequestInit) {
  const url = new URL(input instanceof Request ? input.url : input)
  stripeStub.keys.add(new Headers(init?.headers).get('authorization') ?? '')
  const path = url.pathname.replace('/v1/', '')
  const status = url.searchParams.get('status')
  stripeStub.requests.push(path === 'subscriptions' ? `list:${status ?? 'default'}` : path)
  const failure = stripeStub.failure
  if (failure && failure.times > 0 && path === 'subscriptions' && stripeStub.lists + 1 >= failure.fromList) {
    failure.times--
    if (failure.kind === 'network')
      throw new TypeError('fetch failed')
    if (failure.kind === '500')
      return json({ error: { type: 'api_error', message: 'boom' } }, 500)
    if (failure.kind === '429')
      return json({ error: { type: 'invalid_request_error', code: 'rate_limit', message: 'slow down' } }, 429)
    return missing('No such customer')
  }
  if (path !== 'subscriptions') {
    const found = stripeStub.subscriptions.find(row => row.id === path.split('/')[1])
    return found ? json(subscription(found.id, found.status)) : missing('No such subscription')
  }
  stripeStub.lists++
  const matching = stripeStub.subscriptions.filter(row => status === 'all' || (status ? row.status === status : row.status !== 'canceled'))
  const after = url.searchParams.get('starting_after')
  const rest = after ? matching.slice(matching.findIndex(row => row.id === after) + 1) : matching
  const limit = Number(url.searchParams.get('limit') ?? 10)
  if (limit < 1 || limit > 100)
    return json({ error: { type: 'invalid_request_error', message: 'Invalid limit' } }, 400)
  return json({ object: 'list', url: '/v1/subscriptions', has_more: rest.length > limit, data: rest.slice(0, limit).map(row => subscription(row.id, row.status)) })
}

const context = { get: (key: string) => key === 'requestId' ? 'lookup-test' : undefined } as any

// Runs through the SDK and rate-limit backoffs without waiting for them.
async function settle<T>(promise: Promise<T>) {
  let done = false
  const tracked = promise.finally(() => { done = true })
  for (let i = 0; i < 50 && !done; i++)
    await vi.advanceTimersByTimeAsync(1000)
  return tracked
}

function given(statuses: readonly Status[]) {
  stripeStub.subscriptions = statuses.map((status, index) => ({ id: `sub_${index}_${status}`, status }))
  stripeStub.requests = []
  stripeStub.lists = 0
}

// The rule: active, then trialing, then past_due, and the first one Stripe lists for that status.
function expectedId() {
  for (const status of TRACKED) {
    const found = stripeStub.subscriptions.find(row => row.status === status)
    if (found)
      return found.id
  }
  return null
}

async function lookup() {
  const result = await settle(getActiveSubscription(context, 'cus_test', null))
  if (result.ok)
    return result.data.subscriptionId
  expect(result.reason).toBe('not_found')
  return null
}

const lists = () => stripeStub.requests.filter(request => request.startsWith('list:'))
const filler = (count: number, status: Status = 'unpaid') => Array.from<Status>({ length: count }).fill(status)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('fetch', stripeFetch)
  state.account = 'ee'
  state.writes = []
  stripeStub.failure = null
  stripeStub.keys.clear()
  given([])
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('active subscription lookup', () => {
  it('picks the same subscription for every mix of up to three statuses', async () => {
    const mixes: Status[][] = [[]]
    for (const a of STATUSES) {
      mixes.push([a])
      for (const b of STATUSES) {
        mixes.push([a, b])
        for (const c of STATUSES)
          mixes.push([a, b, c])
      }
    }
    for (const mix of mixes) {
      given(mix)
      expect(await lookup(), mix.join(' > ')).toBe(expectedId())
    }
  })

  it.each([
    ['active only after the first page', [...filler(100), 'active']],
    ['active after the first page beats trialing and past_due on it', ['past_due', 'trialing', ...filler(99), 'active', 'active']],
    ['trialing after the first page beats past_due on it', ['past_due', ...filler(120), 'trialing', 'trialing']],
    ['past_due on the third page', [...filler(230), 'past_due', 'past_due']],
    ['the newest trialing, on the first page', ['trialing', ...filler(120), 'trialing']],
    ['nothing tracked on any page', filler(230, 'incomplete_expired')],
    ['exactly one full page', [...filler(99), 'past_due']],
    ['canceled ones never fill the page', [...filler(150, 'canceled'), 'past_due']],
  ] as [string, Status[]][])('several pages: %s', async (_name, statuses) => {
    given(statuses)
    expect(await lookup()).toBe(expectedId())
    expect(lists().length).toBeLessThanOrEqual(4)
  })

  it.each([
    ['no subscription', []],
    ['only past_due', ['past_due']],
    ['only untracked statuses', ['unpaid', 'paused', 'incomplete', 'incomplete_expired', 'canceled']],
    ['active on a page that has more', ['active', ...filler(120)]],
  ] as [string, Status[]][])('needs one list call: %s', async (_name, statuses) => {
    given(statuses)
    await lookup()
    expect(lists()).toEqual(['list:default'])
  })

  it.each([['ee', 'Bearer sk_test_ee'], ['us', 'Bearer sk_test_us']] as const)('reads only the %s billing account', async (account, key) => {
    state.account = account
    given(['past_due', 'active'])
    expect(await lookup()).toBe('sub_1_active')
    expect([...stripeStub.keys]).toEqual([key])
  })

  it('reports a customer Stripe does not know as not found', async () => {
    stripeStub.failure = { kind: 'resource_missing', fromList: 1, times: 1 }
    expect(await lookup()).toBeNull()
  })

  describe.each(['429', '500', 'network'] as const)('unclear read: %s', (kind) => {
    it.each([
      ['the first list call', [], 1],
      ['the second list call', filler(120), 2],
      ['the last list call, with past_due already seen', ['past_due', ...filler(120)], 3],
    ] as [string, Status[], number][])('on %s is a read error and leaves the stored plan alone', async (_name, statuses, fromList) => {
      given(statuses)
      stripeStub.failure = { kind, fromList, times: Infinity }
      expect(await settle(getActiveSubscription(context, 'cus_test', null))).toMatchObject({ ok: false, reason: 'read_error' })

      given(statuses)
      expect(await settle(syncSubscriptionData(context, 'cus_test', null))).toEqual({ ok: false })
      expect(state.writes).toEqual([])
    })

    it('recovers when a retry succeeds', async () => {
      given(['past_due'])
      stripeStub.failure = { kind, fromList: 1, times: 1 }
      expect(await lookup()).toBe('sub_0_past_due')
    })
  })

  it('writes canceled only after Stripe confirmed there is nothing tracked', async () => {
    given(['unpaid', 'canceled'])
    expect(await settle(syncSubscriptionData(context, 'cus_test', null))).toEqual({ ok: true, subscriptionFound: false })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]).toContain('"canceled"')
  })
})
