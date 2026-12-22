import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../supabase/functions/_backend/utils/hono.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { post } from '../supabase/functions/_backend/public/app/post.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

const mocks = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/ab_tests.ts', () => ({ getOrCreateUserABTests: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({ getPgClient: mocks.connect, closeClient: vi.fn(), logPgError: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({ checkPermission: async () => true }))
vi.mock('../supabase/functions/_backend/utils/app_creator.ts', () => ({ addAppCreatorToOnboarding: () => ({}), resolveAppCreatorEmail: () => 'test@example.com' }))
vi.mock('../supabase/functions/_backend/utils/storage.ts', () => ({ createSignedImageUrl: vi.fn(), getStorageAllowedOrigins: vi.fn(), resolveWritableImageValue: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    canRunInBackground: () => false,
    backgroundTask: (_c: unknown, p: unknown) => p,
  }
})

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const context = {
  get: () => ({ userId: '00000000-0000-4000-8000-000000000002', claims: { email: 'test@example.com' } }),
  json: (value: unknown) => Response.json(value),
} as unknown as Context<MiddlewareKeyVariables>

describe('app create with app ids over the analytics index limit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.connect.mockImplementation(() => mockPgClient(mocks.query))
  })

  it('creates apps whose id exceeds 96 bytes (analytics maps the index)', async () => {
    const appId = oversizeReverseDomainAppId()
    const body = { app_id: appId, name: 'Legacy long', owner_org: ORG_ID }
    mocks.query.mockImplementation(async (_text: string, values?: readonly unknown[]) => ({
      rows: [{ ...body, icon_url: '' }],
    }))

    const response = await post(context, body)

    expect(response.status).toBe(200)
    expect(mocks.query).toHaveBeenCalled()
    const insertCall = mocks.query.mock.calls.find(([, values]) => values?.includes(appId))
    expect(insertCall).toBeDefined()
    await expect(response.json()).resolves.toMatchObject({ app_id: appId })
  })
})
