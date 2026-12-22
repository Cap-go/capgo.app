import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../supabase/functions/_backend/utils/hono.ts'
import { HTTPException } from 'hono/http-exception'
import { describe, expect, it, vi } from 'vitest'
import { post } from '../supabase/functions/_backend/public/app/post.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

vi.mock('../supabase/functions/_backend/utils/ab_tests.ts', () => ({ getOrCreateUserABTests: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({ getPgClient: vi.fn(), closeClient: vi.fn(), logPgError: vi.fn() }))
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

describe('app create analytics index limit', () => {
  it('returns 400 for new apps over the analytics app id byte budget', async () => {
    const appId = oversizeReverseDomainAppId()
    await expect(post(context, { app_id: appId, name: 'Legacy long', owner_org: ORG_ID })).rejects.toSatisfy(
      (error: unknown) => error instanceof HTTPException && error.status === 400,
    )
  })
})