import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const FORBIDDEN_ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const { state, sendTracking, cloudlog, checkPermission, broadcast, recordBento, queueSend, from, markChecklist, markLogin, markAiAgent } = vi.hoisted(() => ({
  state: { actorId: 'actor-a' },
  sendTracking: vi.fn(),
  cloudlog: vi.fn(),
  checkPermission: vi.fn(),
  broadcast: vi.fn(),
  recordBento: vi.fn(),
  queueSend: vi.fn(),
  from: vi.fn(),
  markChecklist: vi.fn(),
  markLogin: vi.fn(),
  markAiAgent: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  parseBody: (c: Context) => c.req.json(),
  quickError: (status: number, error: string, message: string, moreInfo: Record<string, unknown> = {}) => {
    throw new HTTPException(status as 400, { res: Response.json(Object.keys(moreInfo).length ? { error, message, moreInfo } : { error }, { status }) })
  },
  simpleError: () => { throw new HTTPException(400) },
  useCors: (_c: Context, next: () => Promise<void>) => next(),
}))
vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (c: Context, next: () => Promise<void>) => {
    c.set('requestId', 'request-id')
    c.set('auth', { userId: state.actorId, jwt: 'jwt-secret' })
    await next()
  },
}))
vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({ cloudlog, cloudlogErr: cloudlog }))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission }))
vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: sendTracking,
  addAuthenticatedApiKeyIdToTrackingPayload: (payload: unknown) => payload,
}))
// Caller-scoped lookups: `from` receives the table each SQL statement reads and returns its rows.
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({ getPgClient: async () => ({}), closeClient: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  authPrincipal: () => ({ kind: 'jwt', userId: state.actorId }),
  withRlsTransaction: (_pg: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(mockPgClient(async (text: string) => ({
    rows: (await from(/FROM public\.(\w+)/.exec(text)?.[1])) ?? [],
  }))),
  queryJson: async (_client: unknown, text: string) => from(/FROM public\.(\w+)/.exec(text)?.[1]),
}))
vi.mock('../backend/functions/_backend/utils/posthog.ts', () => ({ trackPosthogEvent: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/realtime_broadcast.ts', () => ({ broadcastCLIEvent: broadcast }))
vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({ backgroundTask: (_c: Context, promise: Promise<unknown>) => promise }))
vi.mock('../backend/functions/_backend/utils/app_onboarding_login.ts', () => ({ markAppOnboardingLoginFromTracking: markLogin }))
vi.mock('../backend/functions/_backend/utils/ai_onboarding_agent.ts', () => ({ markAiOnboardingAgentConnected: markAiAgent }))
vi.mock('../backend/functions/_backend/utils/builder_onboarding_checklist.ts', () => ({ markBuilderChecklistFromAnalytics: markChecklist }))
vi.mock('../backend/functions/_backend/utils/user_bento_events.ts', () => ({ recordUserBentoEvent: recordBento }))
vi.mock('../backend/functions/_backend/utils/onboarding_copy_tracking.ts', () => ({ buildAiInstructionsCopiedBentoEvent: () => undefined }))

const { app } = await import('../backend/functions/_backend/private/events.ts')
const acceptedAt = Date.parse('2026-10-06T10:00:00Z')
const clientEventId = '031c6527-7d90-442d-9abd-17f442067e20'

async function request(overrides: Record<string, unknown> = {}, env: Record<string, unknown> = { POSTHOG_QUEUE: { send: queueSend } }) {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer jwt-secret', 'cf-connecting-ip': '192.0.2.1' },
    body: JSON.stringify({ channel: 'usage', event: 'Tracked Event', tracking_version: 2, ...overrides }),
  }, env)
}

beforeEach(() => {
  state.actorId = 'actor-a'
  vi.spyOn(Date, 'now').mockReturnValue(acceptedAt)
  queueSend.mockResolvedValue(undefined)
  from.mockImplementation((table: string) => {
    if (table === 'apps')
      return [{ owner_org: ORG_A, name: 'Example app' }]
    if (table === 'orgs')
      return [{ id: ORG_A, name: 'Example org' }]
    return []
  })
  sendTracking.mockResolvedValue(undefined)
  checkPermission.mockResolvedValue(true)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('/private/events durable acceptance', () => {
  it('accepts old clients without an ID and only adds event_id to the existing response', async () => {
    const response = await request()
    expect(response.status).toBe(200)
    const body = await response.json() as { status: string, event_id: string }
    expect(body).toEqual({ status: 'ok', event_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(sendTracking.mock.calls[0][1]).toMatchObject({ event_id: body.event_id, occurred_at: new Date(acceptedAt).toISOString(), accepted_at: new Date(acceptedAt).toISOString() })
    expect(recordBento).toHaveBeenCalledOnce()
    expect(queueSend.mock.calls[0][0]).toMatchObject({ event_id: body.event_id, payload: { timestamp: new Date(acceptedAt).toISOString(), distinct_id: 'actor-a', ip: '192.0.2.1' } })
    expect(queueSend.mock.calls[0][1]).toEqual({ contentType: 'json' })
    expect(sendTracking.mock.calls[0][2]).toEqual({ posthog: false })
  })

  it.each(['Org Created'])('reserves %s for committed database handlers', async (event) => {
    expect((await request({ event })).status).toBe(400)
    expect(queueSend).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
  })

  it('preserves legacy invitation success submissions and their dashboard dimensions', async () => {
    const response = await request({
      event: 'organization_membership_invitation_accepted',
      tags: { flow: 'new_user_magic_link', account_state: 'created', entry_path: '/invitation', pending_invitation_count: 1 },
    })
    expect(response.status).toBe(200)
    expect(queueSend).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({
        event: 'organization_membership_invitation_accepted',
        tags: expect.objectContaining({ flow: 'new_user_magic_link', account_state: 'created', entry_path: '/invitation', pending_invitation_count: 1 }),
      }),
    }), { contentType: 'json' })
  })

  it('returns the same accepted event ID across retries, scoped to authenticated actor and authorized org', async () => {
    const payload = { client_event_id: clientEventId, org_id: ORG_A, user_id: 'spoofed-actor', timestamp: acceptedAt - 1000 }
    const first = await (await request(payload)).json() as { status: string, event_id: string } as { status: string, event_id: string }
    const retry = await (await request(payload)).json() as { status: string, event_id: string }
    state.actorId = 'actor-b'
    const otherActor = await (await request(payload)).json() as { status: string, event_id: string }
    state.actorId = 'actor-a'
    const otherOrg = await (await request({ ...payload, org_id: ORG_B })).json() as { status: string, event_id: string }
    expect(retry.event_id).toBe(first.event_id)
    expect(new Set([first.event_id, otherActor.event_id, otherOrg.event_id]).size).toBe(3)
    expect(sendTracking.mock.calls[0][1]).toMatchObject({ event_id: first.event_id, user_id: 'actor-a', groups: { organization: ORG_A }, occurred_at: new Date(acceptedAt - 1000).toISOString() })
  })

  it('supports legacy organization-as-user identity without trusting it as the actor', async () => {
    const payload = { tracking_version: 1, user_id: ORG_A, client_event_id: clientEventId }
    const first = await (await request(payload)).json() as { status: string, event_id: string } as { status: string, event_id: string }
    state.actorId = 'actor-b'
    const other = await (await request(payload)).json() as { status: string, event_id: string }
    expect(other.event_id).not.toBe(first.event_id)
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'org.read', { orgId: ORG_A })
  })

  it('rejects unauthorized org scope before accepting or delivering an event', async () => {
    checkPermission.mockResolvedValue(false)
    expect((await request({ org_id: FORBIDDEN_ORG, client_event_id: clientEventId })).status).toBe(403)
    expect(sendTracking).not.toHaveBeenCalled()
    expect(cloudlog).not.toHaveBeenCalled()
    expect(queueSend).not.toHaveBeenCalled()
  })

  it.each([null, 5, '', 'invalid'])('rejects a malformed supplied ID %s without delivery', async (client_event_id) => {
    expect((await request({ client_event_id })).status).toBe(400)
    expect(sendTracking).not.toHaveBeenCalled()
    expect(queueSend).not.toHaveBeenCalled()
  })

  it('freezes timing before background delivery and ignores forged canonical metadata', async () => {
    sendTracking.mockImplementation(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(acceptedAt + 10000)
    })
    const response = await request({ timestamp: acceptedAt + 86400_000, event_id: 'forged', occurred_at: 'forged', accepted_at: 'forged' })
    expect(response.status).toBe(200)
    expect(sendTracking.mock.calls[0][1]).toMatchObject({ timestamp: acceptedAt, occurred_at: new Date(acceptedAt).toISOString(), accepted_at: new Date(acceptedAt).toISOString() })
    expect(cloudlog).toHaveBeenCalledWith(expect.objectContaining({ message: 'tracking_event_accepted', duration_ms: 10000, timestamp_source: 'clamped' }))
  })

  it('keeps delivery details internal and logs acceptance without sensitive payload fields', async () => {
    const response = await request({
      org_id: ORG_A,
      client_event_id: clientEventId,
      event: 'customer-secret@example.com',
      description: 'private-description',
      tags: { email: 'customer-secret@example.com', jwt: 'jwt-secret', arbitrary: 'full-tags-secret' },
      nonPersonTags: { email: 'customer-secret@example.com' },
    })
    expect(await response.json()).toEqual({ status: 'ok', event_id: expect.any(String) })
    const acceptance = cloudlog.mock.calls.find(([log]) => log.message === 'tracking_event_accepted')?.[0]
    expect(acceptance).toEqual({
      requestId: 'request-id',
      message: 'tracking_event_accepted',
      event_id: expect.any(String),
      occurred_at: new Date(acceptedAt).toISOString(),
      accepted_at: new Date(acceptedAt).toISOString(),
      id_source: 'client',
      timestamp_source: 'server',
      duration_ms: 0,
    })
    for (const sensitive of ['@example.com', 'jwt-secret', 'private-description', 'full-tags-secret', 'actor-a', ORG_A])
      expect(JSON.stringify(cloudlog.mock.calls)).not.toContain(sensitive)
  })

  it('retains the console-only delivery path and includes the accepted ID', async () => {
    const response = await request({ org_id: ORG_A, notifyConsole: true, client_event_id: clientEventId })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', event_id: expect.any(String) })
    expect(broadcast).toHaveBeenCalledOnce()
    expect(queueSend).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
  })

  it('maps Checkout Started to the user:checkout_started Bento event when billing can be updated', async () => {
    const response = await request({
      event: 'Checkout Started',
      org_id: ORG_A,
      tags: {
        product_id: 'prod_team',
        plan_name: 'Team',
        recurrence: 'month',
        checkout_source: 'plans_upgrade',
        current_plan_name: 'Maker',
        plan_price: 49,
        plan_price_monthly: 49,
        plan_price_yearly: 490,
      },
    })
    expect(response.status).toBe(200)
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'org.update_billing', { orgId: ORG_A })
    expect(sendTracking.mock.calls[0][1]).toMatchObject({
      event: 'Checkout Started',
      sentToBento: true,
      bento: {
        event: 'user:checkout_started',
        audience: 'billing',
        data: {
          org_id: ORG_A,
          org_name: 'Example org',
          product_id: 'prod_team',
          plan_name: 'Team',
          plan_type: 'monthly',
          recurrence: 'month',
          checkout_source: 'plans_upgrade',
          current_plan_name: 'Maker',
          plan_price: 49,
          plan_price_monthly: 49,
          plan_price_yearly: 490,
        },
      },
    })
  })

  it('rejects Checkout Started when the caller cannot update billing', async () => {
    checkPermission.mockImplementation(async (_c, permission) => permission !== 'org.update_billing')
    expect((await request({ event: 'Checkout Started', org_id: ORG_A })).status).toBe(403)
    expect(queueSend).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
  })

  it('rejects Checkout Started without a verified organization', async () => {
    expect((await request({ event: 'Checkout Started' })).status).toBe(403)
    expect(queueSend).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
  })

  it('records a paid add-on request when billing can be updated', async () => {
    const response = await request({
      channel: 'billing',
      event: 'pricing_addon_enable_requested',
      org_id: ORG_A,
      nonPersonTags: { addons: ['sso_rbac'], variant: 'modular_addons', variant_source: 'override' },
    })
    expect(response.status).toBe(200)
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'org.update_billing', { orgId: ORG_A })
    expect(queueSend).toHaveBeenCalledOnce()
    expect(queueSend.mock.calls[0][0].payload.nonPersonTags).toEqual({
      addons: ['sso_rbac'],
      variant: 'modular_addons',
      variant_source: 'override',
    })
  })

  it.each([
    ['a billing reader', { org_id: ORG_A }],
    ['a billing reader using console delivery', { org_id: ORG_A, notifyConsole: true }],
    ['a caller without a verified organization', {}],
  ])('rejects a paid add-on request from %s', async (_caller, scope) => {
    checkPermission.mockImplementation(async (_c, permission) => permission !== 'org.update_billing')
    expect((await request({ channel: 'billing', event: 'pricing_addon_enable_requested', ...scope })).status).toBe(403)
    expect(queueSend).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
  })

  it('does not require billing access for other billing-channel events', async () => {
    checkPermission.mockImplementation(async (_c, permission) => permission !== 'org.update_billing')
    expect((await request({ channel: 'billing', event: 'Plans Viewed', org_id: ORG_A })).status).toBe(200)
    expect(queueSend).toHaveBeenCalledOnce()
  })
})

describe('queue persistence boundary', () => {
  it('awaits enqueue after authorization and before Bento enrichment or state writes', async () => {
    let persist!: () => void
    queueSend.mockImplementation(() => new Promise<void>((resolve) => {
      persist = resolve
    }))
    const response = request({ event: 'onboarding-step-done', org_id: ORG_A, tags: { app_id: 'com.example.queue' } })
    await vi.waitFor(() => expect(queueSend).toHaveBeenCalledOnce())
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'app.read', { appId: 'com.example.queue' })
    expect(from.mock.calls.map(([table]) => table)).toEqual(['apps'])
    expect(sendTracking).not.toHaveBeenCalled()
    expect(markChecklist).not.toHaveBeenCalled()
    expect(markLogin).not.toHaveBeenCalled()
    expect(markAiAgent).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
    persist()
    expect((await response).status).toBe(200)
    expect(from.mock.calls.length).toBeGreaterThan(1)
    expect(sendTracking).toHaveBeenCalledWith(expect.anything(), expect.anything(), { posthog: false })
    expect(markAiAgent).toHaveBeenCalledOnce()
  })

  it.each(['CLI Command Succeeded', 'scan_started', 'App TUS done'])('keeps side effects but skips PostHog for %s', async (event) => {
    const response = await request({ channel: 'cli-usage', event, org_id: ORG_A })
    expect(response.status).toBe(200)
    expect(queueSend).not.toHaveBeenCalled()
    expect(sendTracking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ event }), { posthog: false })
    expect(recordBento).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sourceEvent: event }))
    expect(markLogin).toHaveBeenCalledOnce()
    expect(markAiAgent).toHaveBeenCalledOnce()
  })

  it.each(['missing', 'failed'])('fails closed when the queue is %s without later side effects', async (mode) => {
    queueSend.mockRejectedValue(new Error('secret queue error'))
    const response = await request({ org_id: ORG_A, event: 'onboarding-step-done' }, mode === 'missing' ? {} : undefined)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'event_queue_unavailable' })
    expect(sendTracking).not.toHaveBeenCalled()
    expect(from).not.toHaveBeenCalled()
    expect(markChecklist).not.toHaveBeenCalled()
    expect(markLogin).not.toHaveBeenCalled()
    expect(markAiAgent).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
    expect(JSON.stringify(cloudlog.mock.calls)).not.toContain('secret queue error')
  })

  it('returns 413 for an encoded UTF-8 snapshot over the safe size limit', async () => {
    const response = await request({ description: '雪'.repeat(35 * 1024) })
    expect(response.status).toBe(413)
    expect(queueSend).not.toHaveBeenCalled()
    expect(from).not.toHaveBeenCalled()
    expect(sendTracking).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
  })

  it.each([{ event: 4 }, { tags: 'invalid' }, { nonPersonTags: { depth: [[[[[[[[[[1]]]]]]]]]] } }])('rejects invalid provider payloads before any side effects', async (payload) => {
    expect((await request(payload)).status).toBe(400)
    expect(queueSend).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
  })

  it('excludes auth, raw body, Bento and caller group overrides from the provider snapshot', async () => {
    const response = await request({
      org_id: ORG_A,
      user_id: 'spoofed-actor',
      groups: { organization: 'forged-org' },
      bento: { secret: 'bento-secret' },
      jwt: 'body-jwt',
      token: 'capgo-secret',
      tags: { authorization: 'jwt-secret', $groups: { organization: 'forged-org' }, keep: 'safe' },
      nonPersonTags: { nested: { api_key: 'key-secret', jwt: 'tag-jwt', values: [{ token: 'nested-token', keep: true }] } },
    })
    expect(response.status).toBe(200)
    const snapshot = queueSend.mock.calls[0][0]
    expect(snapshot).toMatchObject({ source: 'private_events', payload: { distinct_id: 'actor-a', groups: { organization: ORG_A }, tags: { keep: 'safe' } } })
    const encoded = JSON.stringify(snapshot)
    for (const secret of ['jwt-secret', 'body-jwt', 'capgo-secret', 'bento-secret', 'key-secret', 'tag-jwt', 'nested-token', 'forged-org', 'spoofed-actor'])
      expect(encoded).not.toContain(secret)
    expect(snapshot.payload.nonPersonTags).toEqual({ nested: { values: [{ keep: true }] } })
    expect(Object.keys(snapshot)).toEqual(['version', 'source', 'event_id', 'accepted_at', 'request_id', 'payload'])
  })

  it('keeps the accepted snapshot independent of later tracking mutations', async () => {
    sendTracking.mockImplementation(async (_c, payload) => {
      payload.tags.keep = 'changed'
      payload.nonPersonTags.nested.keep = 'changed'
    })
    expect((await request({ tags: { keep: 'original' }, nonPersonTags: { nested: { keep: 'original' } } })).status).toBe(200)
    expect(queueSend.mock.calls[0][0].payload.tags.keep).toBe('original')
    expect(queueSend.mock.calls[0][0].payload.nonPersonTags.nested.keep).toBe('original')
  })

  it.each([undefined, clientEventId])('preserves the original retry identity when the derived enqueue fails (client ID: %s)', async (client_event_id) => {
    queueSend.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('derived queue unavailable'))
    const payload = { event: 'Bundle Incompatible', org_id: ORG_A, client_event_id, tags: { app_id: 'com.example.queue', channel_overwritten: true, incompatibility_accepted: true } }
    const response = await request(payload)
    expect(response.status).toBe(503)
    const failure = await response.json() as { error: string, message: string, moreInfo: { client_event_id: string, event_id: string, timestamp: number, primary_event_queued: boolean, derived_event_queued: boolean } }
    const primary = queueSend.mock.calls[0][0]
    const derived = queueSend.mock.calls[1][0]
    expect(failure).toEqual({
      error: 'event_queue_unavailable',
      message: 'Primary event was queued but the derived event was not; retry with this client_event_id and timestamp',
      moreInfo: { client_event_id: client_event_id ?? expect.stringMatching(/^[0-9a-f-]{36}$/), event_id: primary.event_id, timestamp: acceptedAt, primary_event_queued: true, derived_event_queued: false },
    })
    expect(failure.moreInfo.client_event_id).not.toBe(primary.event_id)
    expect(sendTracking).not.toHaveBeenCalled()
    expect(markChecklist).not.toHaveBeenCalled()
    expect(markLogin).not.toHaveBeenCalled()
    expect(markAiAgent).not.toHaveBeenCalled()
    expect(recordBento).not.toHaveBeenCalled()
    vi.spyOn(Date, 'now').mockReturnValue(acceptedAt + 10000)
    const retry = await request({ ...payload, client_event_id: failure.moreInfo.client_event_id, timestamp: failure.moreInfo.timestamp })
    expect(retry.status).toBe(200)
    expect(queueSend.mock.calls[2][0]).toMatchObject({ event_id: primary.event_id, payload: { timestamp: primary.payload.timestamp } })
    expect(queueSend.mock.calls[3][0]).toMatchObject({ event_id: derived.event_id, payload: { timestamp: derived.payload.timestamp } })
  })

  it('does not classify a failed channel lookup as a non-default channel', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'apps')
        return [{ owner_org: ORG_A, name: 'Example app', bundle_incompatible_alert: 'default' }]
      if (table === 'channels')
        throw new Error('channel lookup unavailable')
      return []
    })
    const response = await request({
      event: 'Bundle Incompatible',
      org_id: ORG_A,
      tags: { app_id: 'com.example.queue', channel: 'production', channel_overwritten: true },
    })
    expect(response.status).toBe(200)
    expect(queueSend).toHaveBeenCalledTimes(1)
    expect(sendTracking.mock.calls[0][1].bento).toBeUndefined()
  })

  it('skips the incompatible-bundle email for a non-default channel', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'apps')
        return [{ owner_org: ORG_A, name: 'Example app', default_upload_channel: 'staging', bundle_incompatible_alert: 'default' }]
      if (table === 'channels')
        return [{ default_download: false }]
      if (table === 'orgs')
        return [{ id: ORG_A, name: 'Example org' }]
      return []
    })
    const response = await request({
      event: 'Bundle Incompatible',
      org_id: ORG_A,
      tags: { app_id: 'com.example.queue', channel: 'staging', channel_overwritten: true, version_new_name: '1.2.0', version_old_name: '1.1.0' },
    })
    expect(response.status).toBe(200)
    expect(queueSend.mock.calls[1][0].payload.tags.outcome).toBe('skipped_non_default_channel')
    expect(sendTracking.mock.calls[0][1]).toMatchObject({ sentToBento: false })
    expect(sendTracking.mock.calls[0][1].bento).toBeUndefined()
  })

  it('still emails the incompatible-bundle warning for the default channel and for every channel when opted in', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'apps')
        return [{ owner_org: ORG_A, name: 'Example app', default_upload_channel: 'staging', bundle_incompatible_alert: 'default' }]
      if (table === 'channels')
        return [{ default_download: true }]
      if (table === 'orgs')
        return [{ id: ORG_A, name: 'Example org' }]
      return []
    })
    const onDefault = await request({
      event: 'Bundle Incompatible',
      org_id: ORG_A,
      tags: { app_id: 'com.example.queue', source: 'promotion', channel: 'production', channel_overwritten: true, version_new_name: '1.2.0', version_old_name: '1.1.0' },
    })
    expect(onDefault.status).toBe(200)
    expect(sendTracking.mock.calls[0][1].bento).toMatchObject({ event: 'bundle_incompatible', data: { channel: 'production' } })

    from.mockImplementation((table: string) => {
      if (table === 'apps')
        return [{ owner_org: ORG_A, name: 'Example app', default_upload_channel: 'staging', bundle_incompatible_alert: 'all' }]
      if (table === 'channels')
        return [{ default_download: false }]
      if (table === 'orgs')
        return [{ id: ORG_A, name: 'Example org' }]
      return []
    })
    const onAll = await request({
      event: 'Bundle Incompatible',
      org_id: ORG_A,
      client_event_id: '131c6527-7d90-442d-9abd-17f442067e21',
      tags: { app_id: 'com.example.queue', channel: 'staging', channel_overwritten: true, version_new_name: '1.2.0', version_old_name: '1.1.0' },
    })
    expect(onAll.status).toBe(200)
    expect(sendTracking.mock.calls[1][1].bento).toMatchObject({ event: 'bundle_incompatible', data: { channel: 'staging' } })
  })

  it('suppresses promotion mail when the destination strategy protects the previous native version', async () => {
    from.mockImplementation((table: string) => {
      if (table === 'apps')
        return [{ owner_org: ORG_A, name: 'Example', bundle_incompatible_alert: 'default' }]
      if (table === 'channels')
        return [{ default_download: true, disable_auto_update: 'version_number' }]
      if (table === 'app_versions')
        return [{ id: 2, min_update_version: '2.0.0' }]
      return []
    })
    const response = await request({
      event: 'Bundle Incompatible',
      org_id: ORG_A,
      tags: { source: 'promotion', app_id: 'com.example.queue', channel: 'production', channel_overwritten: true, version_new_name: '2.1.0', version_old_name: '1.1.0' },
    })
    expect(response.status).toBe(200)
    expect(queueSend.mock.calls[1][0].payload.tags.outcome).toBe('skipped_protected_promotion')
    expect(sendTracking.mock.calls[0][1].bento).toBeUndefined()
  })

  it('queues the existing derived email outcome with stable identity and the same frozen time', async () => {
    const payload = { event: 'Bundle Incompatible', org_id: ORG_A, client_event_id: clientEventId, tags: { app_id: 'com.example.queue', channel_overwritten: true, incompatibility_accepted: true } }
    expect((await request(payload)).status).toBe(200)
    expect(queueSend).toHaveBeenCalledTimes(2)
    const first = queueSend.mock.calls[0][0]
    const derived = queueSend.mock.calls[1][0]
    expect(derived.event_id).not.toBe(first.event_id)
    expect(derived.payload).toMatchObject({ event: 'Bundle Incompatible Email', timestamp: first.payload.timestamp, setPersonProperties: false })
    expect((await request(payload)).status).toBe(200)
    expect(queueSend.mock.calls[3][0].event_id).toBe(derived.event_id)
  })
})
