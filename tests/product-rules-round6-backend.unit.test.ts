import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const USER_ID = '00000000-0000-4000-8000-000000000002'
const WH_ID = '00000000-0000-4000-8000-000000000003'
const DEL_ID = '00000000-0000-4000-8000-000000000004'

const mocks = vi.hoisted(() => ({
  checkWebhookPermissionV2: vi.fn(async () => undefined),
  getWebhookPublicUrlValidationError: vi.fn(async () => null),
  queryJsonOne: vi.fn(),
  pgQuery: vi.fn(),
  closeClient: vi.fn(),
  createDeliveryRecord: vi.fn(),
  deliverWebhook: vi.fn(),
  updateDeliveryResult: vi.fn(async () => undefined),
  checkPermission: vi.fn(async () => true),
  getOrCreateUserABTests: vi.fn(async () => undefined),
  cloudlogErr: vi.fn(),
  logPgError: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/webhooks/index.ts', () => ({
  checkWebhookPermissionV2: mocks.checkWebhookPermissionV2,
}))

vi.mock('../supabase/functions/_backend/utils/webhook.ts', () => ({
  WEBHOOK_EVENT_TYPES: ['bundle.uploaded', 'channel.updated'],
  isWebhookEventType: (value: string) => value === 'bundle.uploaded' || value === 'channel.updated',
  parseWebhookDeliveryVersion: (value: string) => value === 'legacy' || value === 'standard' ? value : null,
  normalizeWebhookDeliveryVersion: (value: string | null | undefined) => value === 'standard' ? 'standard' : 'legacy',
  getWebhookPublicUrlValidationError: mocks.getWebhookPublicUrlValidationError,
  getWebhookLogUrlMetadata: (url: string) => ({ host: url }),
  createTestPayload: (orgId: string) => ({ event: 'test.ping', orgId }),
  createDeliveryRecord: mocks.createDeliveryRecord,
  deliverWebhook: mocks.deliverWebhook,
  updateDeliveryResult: mocks.updateDeliveryResult,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient(mocks.pgQuery)),
  closeClient: mocks.closeClient,
  logPgError: mocks.logPgError,
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  queryJsonOne: mocks.queryJsonOne,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: mocks.cloudlogErr,
  serializeError: (err: unknown) => String(err),
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
}))

vi.mock('../supabase/functions/_backend/utils/ab_tests.ts', () => ({
  getOrCreateUserABTests: mocks.getOrCreateUserABTests,
}))

vi.mock('../supabase/functions/_backend/utils/storage.ts', () => ({
  createSignedImageUrl: vi.fn(async () => null),
  getStorageAllowedOrigins: vi.fn(() => []),
  resolveWritableImageValue: vi.fn(() => null),
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    canRunInBackground: vi.fn(() => false),
    backgroundTask: vi.fn(async () => undefined),
  }
})

const { post: postWebhook } = await import('../supabase/functions/_backend/public/webhooks/post.ts')
const { put: putWebhook } = await import('../supabase/functions/_backend/public/webhooks/put.ts')
const { test: testWebhook } = await import('../supabase/functions/_backend/public/webhooks/test.ts')
const { post: postApp } = await import('../supabase/functions/_backend/public/app/post.ts')

function makeContext(authOverrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'requestId')
        return 'req-1'
      if (key === 'auth')
        return { userId: USER_ID, authType: 'jwt', claims: { email: 'dev@example.com' }, ...authOverrides }
      return undefined
    }),
    json: vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), { status })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('product rules round 6 backend input normalization and resilience', () => {
  it('trims webhook name/url, rejects whitespace-only names, and deduplicates events on POST', async () => {
    const auth = { userId: USER_ID, authType: 'jwt' } as any
    await expect(postWebhook(makeContext() as any, {
      orgId: ORG_ID,
      name: '   ',
      url: 'https://hooks.example.com/capgo',
      events: ['bundle.uploaded'],
    }, auth)).rejects.toThrow(/Invalid body/)

    mocks.pgQuery.mockResolvedValueOnce({ rows: [{ id: WH_ID, name: 'Release hook' }] })
    const res = await postWebhook(makeContext() as any, {
      orgId: ` ${ORG_ID} `,
      name: '  Release hook  ',
      url: '  https://hooks.example.com/capgo  ',
      events: ['bundle.uploaded', 'bundle.uploaded', 'channel.updated'],
    }, auth)

    expect(res.status).toBe(201)
    expect(mocks.pgQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.webhooks'),
      [ORG_ID, 'Release hook', 'https://hooks.example.com/capgo', '{"bundle.uploaded","channel.updated"}', true, 'legacy', USER_ID],
    )
  })

  it('trims name/url and deduplicates events on webhook PUT', async () => {
    const auth = { userId: USER_ID, authType: 'jwt' } as any
    await expect(putWebhook(makeContext() as any, {
      orgId: ORG_ID,
      webhookId: WH_ID,
      name: '   ',
    }, auth)).rejects.toThrow(/Invalid body/)

    mocks.pgQuery
      .mockResolvedValueOnce({ rows: [{ id: WH_ID, org_id: ORG_ID, source: null }] })
      .mockResolvedValueOnce({ rows: [{ id: WH_ID, name: 'Updated' }] })

    const res = await putWebhook(makeContext() as any, {
      orgId: ` ${ORG_ID} `,
      webhookId: ` ${WH_ID} `,
      name: '  Updated  ',
      url: '  https://hooks.example.com/next  ',
      events: ['channel.updated', 'channel.updated'],
    }, auth)

    expect(res.status).toBe(200)
    expect(mocks.pgQuery).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('UPDATE public.webhooks'),
      ['Updated', 'https://hooks.example.com/next', '{"channel.updated"}', null, null, WH_ID],
    )
  })

  it('returns the test webhook delivery result even if the secondary attempt_count update fails', async () => {
    const auth = { userId: USER_ID, authType: 'jwt' } as any
    mocks.pgQuery
      .mockResolvedValueOnce({
        rows: [{
          id: WH_ID,
          org_id: ORG_ID,
          url: 'https://hooks.example.com/capgo',
          secret: 'secret',
          delivery_version: 'standard',
        }],
      })
      .mockRejectedValueOnce(new Error('transient db blip'))
    mocks.createDeliveryRecord.mockResolvedValueOnce({ id: DEL_ID })
    mocks.deliverWebhook.mockResolvedValueOnce({ success: true, status: 200, body: 'ok', duration: 42 })

    const res = await testWebhook(makeContext() as any, { orgId: ` ${ORG_ID} `, webhookId: ` ${WH_ID} ` }, auth)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({
      success: true,
      status: 200,
      delivery_id: DEL_ID,
    })
    expect(mocks.cloudlogErr).toHaveBeenCalled()
  })

  it('rejects whitespace-only app names and trims app_id/name/owner_org on app POST', async () => {
    await expect(postApp(makeContext() as any, {
      app_id: 'com.example.app',
      name: '   ',
      owner_org: ORG_ID,
    })).rejects.toThrow(/Missing name/)

    mocks.pgQuery.mockResolvedValueOnce({
      rows: [{ app_id: 'com.example.trimmed', name: 'My App', owner_org: ORG_ID, icon_url: '' }],
    })
    const res = await postApp(makeContext() as any, {
      app_id: '  com.example.trimmed  ',
      name: '  My App  ',
      owner_org: `  ${ORG_ID}  `,
    })
    expect(res.status).toBe(200)
    expect(mocks.pgQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO public.apps'),
      expect.arrayContaining([ORG_ID, 'com.example.trimmed', 'My App']),
    )
  })
})
