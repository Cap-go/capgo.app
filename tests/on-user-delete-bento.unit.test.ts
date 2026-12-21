import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  cancelSubscriptionMock,
  pgQueryMock,
  syncBentoSubscriberTagsMock,
  unsubscribeBentoMock,
} = vi.hoisted(() => ({
  cancelSubscriptionMock: vi.fn(async () => undefined as boolean | undefined),
  pgQueryMock: vi.fn(async (_sql: string, _params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> => ({ rows: [] })),
  syncBentoSubscriberTagsMock: vi.fn<(
    c: unknown,
    update: unknown,
    signal?: AbortSignal,
  ) => Promise<boolean | undefined>>(async () => true),
  unsubscribeBentoMock: vi.fn<(
    c: unknown,
    email: string,
    signal?: AbortSignal,
  ) => Promise<boolean | undefined>>(async () => true),
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  syncBentoSubscriberTags: syncBentoSubscriberTagsMock,
  trackBentoEvent: vi.fn(),
  unsubscribeBento: unsubscribeBentoMock,
}))

vi.mock('../supabase/functions/_backend/utils/hono.ts', async () => {
  const actual = await vi.importActual('../supabase/functions/_backend/utils/hono.ts')
  return {
    ...actual,
    middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => await next(),
  }
})

vi.mock('../supabase/functions/_backend/utils/image_storage.ts', () => ({
  removeImageFolder: vi.fn(async () => 0),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  cancelSubscription: cancelSubscriptionMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient((sql, params) => pgQueryMock(sql, params ? [...params] : []))),
  closeClient: vi.fn(),
}))

const { app } = await import('../supabase/functions/_backend/triggers/on_user_delete.ts')
const { BENTO_DELETED_USER_OPERATION_TIMEOUT_MS } = await import('../supabase/functions/_backend/utils/bento_first_org.ts')

const USER_ID = '11111111-1111-4111-8111-111111111111'

function configureSingleOrgCleanup() {
  const orgId = '22222222-2222-4222-8222-222222222222'
  const roleBindingResults = [
    [{ expires_at: null, org_id: orgId }],
    [{ expires_at: null, org_id: orgId, principal_id: USER_ID }],
    [],
  ]
  let roleBindingRead = 0
  pgQueryMock.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM public.role_bindings'))
      return { rows: roleBindingResults[roleBindingRead++] ?? [] }
    if (sql.includes('FROM public.orgs'))
      return { rows: [{ customer_id: 'cus_deleted_user', id: orgId, management_email: null }] }
    return { rows: [] }
  })
}

function deletedUserRecord() {
  return {
    ban_time: null,
    country: null,
    created_at: '2026-08-03T08:30:00.000Z',
    created_via_invite: false,
    discord_username: null,
    email: ' Deleted.User@Example.COM ',
    email_preferences: {},
    enable_notifications: false,
    first_name: 'Deleted',
    format_locale: null,
    github_id: null,
    github_username: null,
    id: USER_ID,
    image_url: null,
    last_name: 'User',
    onboarding: {},
    opt_for_newsletters: false,
    updated_at: '2026-08-03T09:00:00.000Z',
  }
}

function postDelete() {
  return app.request('http://local/', {
    body: JSON.stringify({
      old_record: deletedUserRecord(),
      record: null,
      schema: 'public',
      table: 'users',
      type: 'DELETE',
    }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
}

describe('user deletion Bento recovery safety', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cancelSubscriptionMock.mockResolvedValue(undefined)
    syncBentoSubscriberTagsMock.mockResolvedValue(true)
    unsubscribeBentoMock.mockResolvedValue(true)
    pgQueryMock.mockResolvedValue({ rows: [] })
  })

  it('suppresses and unsubscribes a no-org user before organization cleanup returns', async () => {
    const response = await postDelete()

    expect(response.status).toBe(200)
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(expect.anything(), [{
      deleteSegments: ['onboarding:awaiting_first_org'],
      email: 'deleted.user@example.com',
      segments: ['onboarding:first_org_recovery_suppressed'],
    }], expect.any(AbortSignal))
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'deleted.user@example.com', expect.any(AbortSignal))
    expect(syncBentoSubscriberTagsMock.mock.invocationCallOrder[0])
      .toBeLessThan(unsubscribeBentoMock.mock.invocationCallOrder[0])
    expect(cancelSubscriptionMock).not.toHaveBeenCalled()
  })

  it.each([
    ['suppression', () => syncBentoSubscriberTagsMock.mockResolvedValue(false)],
    ['suppression exception', () => syncBentoSubscriberTagsMock.mockRejectedValue(new Error('Bento unavailable'))],
    ['unsubscribe', () => unsubscribeBentoMock.mockResolvedValue(false)],
    ['unsubscribe exception', () => unsubscribeBentoMock.mockRejectedValue(new Error('Bento unavailable'))],
  ])('fails for queue retry when Bento %s cleanup fails', async (_label, fail) => {
    fail()

    const response = await postDelete()

    expect(response.status).toBe(500)
    expect(unsubscribeBentoMock).toHaveBeenCalledOnce()
    expect(syncBentoSubscriberTagsMock.mock.invocationCallOrder[0])
      .toBeLessThan(unsubscribeBentoMock.mock.invocationCallOrder[0])
    expect(pgQueryMock).toHaveBeenCalled()
  })

  it('completes subscription cleanup before returning a retryable Bento failure', async () => {
    syncBentoSubscriberTagsMock.mockResolvedValue(false)
    configureSingleOrgCleanup()

    const response = await postDelete()

    expect(response.status).toBe(500)
    expect(cancelSubscriptionMock).toHaveBeenCalledWith(expect.anything(), 'cus_deleted_user')
  })

  it('returns a retryable failure when an RBAC lookup fails', async () => {
    pgQueryMock.mockRejectedValue(new Error('Database unavailable'))

    const response = await postDelete()

    expect(response.status).toBe(500)
    expect(cancelSubscriptionMock).not.toHaveBeenCalled()
  })

  it('returns a retryable failure when Stripe cleanup reports a failure', async () => {
    cancelSubscriptionMock.mockResolvedValue(false)
    configureSingleOrgCleanup()

    const response = await postDelete()

    expect(response.status).toBe(500)
    expect(cancelSubscriptionMock).toHaveBeenCalledWith(expect.anything(), 'cus_deleted_user')
  })

  it('runs subscription cleanup while Bento suppression is still pending', async () => {
    let resolveSuppression!: (value: boolean) => void
    syncBentoSubscriberTagsMock.mockImplementationOnce(async () => await new Promise<boolean>((resolve) => {
      resolveSuppression = resolve
    }))
    configureSingleOrgCleanup()

    const responsePromise = postDelete()

    await vi.waitFor(() => {
      expect(cancelSubscriptionMock).toHaveBeenCalledWith(expect.anything(), 'cus_deleted_user')
    })
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()

    resolveSuppression(true)
    const response = await responsePromise
    expect(response.status).toBe(200)
    expect(unsubscribeBentoMock).toHaveBeenCalledOnce()
  })

  it('still submits unsubscribe and returns a retryable failure when suppression hangs', async () => {
    vi.useFakeTimers()
    try {
      const lifecycleTrace: string[] = []
      let suppressionSignal: AbortSignal | undefined
      let suppressionSettled = false
      syncBentoSubscriberTagsMock.mockImplementationOnce(async (_c, _update, signal) => {
        suppressionSignal = signal
        lifecycleTrace.push('suppression:started')
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => {
            lifecycleTrace.push('suppression:aborted')
            queueMicrotask(resolve)
          }, { once: true })
        })
        suppressionSettled = true
        lifecycleTrace.push('suppression:settled')
        return false
      })
      unsubscribeBentoMock.mockImplementationOnce(async () => {
        expect(suppressionSignal?.aborted).toBe(true)
        expect(suppressionSettled).toBe(true)
        lifecycleTrace.push('unsubscribe:started')
        return true
      })

      const responsePromise = postDelete()
      await vi.advanceTimersByTimeAsync(BENTO_DELETED_USER_OPERATION_TIMEOUT_MS + 1)

      const response = await responsePromise
      expect(response.status).toBe(500)
      expect(unsubscribeBentoMock).toHaveBeenCalledOnce()
      expect(pgQueryMock).toHaveBeenCalled()
      expect(lifecycleTrace).toEqual([
        'suppression:started',
        'suppression:aborted',
        'suppression:settled',
        'unsubscribe:started',
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('bounds a hanging unsubscribe and returns a retryable failure', async () => {
    vi.useFakeTimers()
    try {
      let unsubscribeSignal: AbortSignal | undefined
      unsubscribeBentoMock.mockImplementationOnce(async (_c, _email, signal) => await new Promise<boolean>((resolve) => {
        unsubscribeSignal = signal
        signal?.addEventListener('abort', () => resolve(false), { once: true })
      }))

      const responsePromise = postDelete()
      await vi.advanceTimersByTimeAsync(BENTO_DELETED_USER_OPERATION_TIMEOUT_MS + 1)

      const response = await responsePromise
      expect(response.status).toBe(500)
      expect(syncBentoSubscriberTagsMock).toHaveBeenCalledOnce()
      expect(unsubscribeBentoMock).toHaveBeenCalledOnce()
      expect(unsubscribeSignal?.aborted).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('continues as a no-op when Bento is not configured', async () => {
    syncBentoSubscriberTagsMock.mockResolvedValue(undefined)
    unsubscribeBentoMock.mockResolvedValue(undefined)

    const response = await postDelete()

    expect(response.status).toBe(200)
  })

  it('skips Bento recovery for invite rollbacks that never finished provisioning', async () => {
    const response = await app.request('http://local/', {
      body: JSON.stringify({
        old_record: { ...deletedUserRecord(), created_via_invite: true },
        record: null,
        schema: 'public',
        table: 'users',
        type: 'DELETE',
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })

    expect(response.status).toBe(200)
    expect(syncBentoSubscriberTagsMock).not.toHaveBeenCalled()
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()
    expect(pgQueryMock).toHaveBeenCalled()
    expect(cancelSubscriptionMock).not.toHaveBeenCalled()
  })
})
