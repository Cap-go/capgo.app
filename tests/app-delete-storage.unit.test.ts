import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  deleteObjectsWithPrefix: vi.fn(),
  expireSimulatorSessions: vi.fn(),
  removeImageFolder: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/image_storage.ts', () => ({
  removeImageFolder: (...args: unknown[]) => mocks.removeImageFolder(...args),
}))

vi.mock('../supabase/functions/_backend/public/build/concurrency.ts', () => ({
  expireSimulatorSessions: (...args: unknown[]) => mocks.expireSimulatorSessions(...args),
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => mocks.checkPermission(...args),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: (...args: unknown[]) => mocks.cloudlog(...args),
  cloudlogErr: (...args: unknown[]) => mocks.cloudlogErr(...args),
}))

vi.mock('../supabase/functions/_backend/utils/s3.ts', () => ({
  s3: {
    deleteObjectsWithPrefix: (...args: unknown[]) => mocks.deleteObjectsWithPrefix(...args),
  },
}))

const USER_ID = '11111111-1111-4111-8111-111111111111'
const ORG_ID = '22222222-2222-4222-8222-222222222222'
const APP_ID = 'com.example.app'

// Direct Postgres: the owner_org lookup returns the org, every delete succeeds.
const pgQuery = vi.fn(async (_text: string, _values?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }> => ({ rows: [] }))
const pgClient = mockPgClient(pgQuery)

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(),
  getPgExecutor: vi.fn(),
  getPgClient: vi.fn(async () => pgClient),
  withPgTransaction: async (_pg: unknown, run: (client: unknown) => Promise<unknown>) => run(pgClient),
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>(),
  getEnv: () => '',
}))

// The app delete request makes no HTTP call: no Supabase Storage, no R2 over S3.
const fetchMock = vi.fn(async (url: string) => {
  throw new Error(`unexpected fetch ${url}`)
})
vi.stubGlobal('fetch', fetchMock)

const { deleteApp } = await import('../supabase/functions/_backend/public/app/delete.ts')

function createContext() {
  return {
    get: vi.fn(() => undefined),
    json: (body: unknown) => Response.json(body),
  } as any
}

describe('app delete storage cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pgQuery.mockImplementation(async text => ({ rows: /SELECT owner_org\s+FROM public\.apps/.test(text) ? [{ owner_org: ORG_ID }] : [] }))
    mocks.checkPermission.mockResolvedValue(true)
    mocks.deleteObjectsWithPrefix.mockResolvedValue(0)
    mocks.removeImageFolder.mockResolvedValue(0)
    mocks.expireSimulatorSessions.mockResolvedValue(undefined)
  })

  it('leaves storage cleanup to on_app_delete and never calls Supabase Storage', async () => {
    const response = await deleteApp(createContext(), APP_ID, { key: 'test-key', user_id: USER_ID } as any)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    // R2 bundle storage and the app icon are deleted once, in bounded passes, by the
    // on_app_delete trigger; the request no longer lists or deletes them itself.
    expect(mocks.deleteObjectsWithPrefix).not.toHaveBeenCalled()
    expect(mocks.removeImageFolder).not.toHaveBeenCalled()
    // The legacy Supabase Storage `apps` bucket is no longer touched.
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.cloudlogErr).not.toHaveBeenCalled()
    expect(pgQuery).toHaveBeenCalledWith(expect.stringMatching(/^DELETE FROM public\.apps\s+WHERE app_id = \$1$/), [APP_ID])
  })

  it('settles simulator sessions whose device stopped before the app delete settles the rest', async () => {
    const order: string[] = []
    mocks.expireSimulatorSessions.mockImplementation(async () => {
      order.push('settle')
    })
    pgQuery.mockImplementation(async (text: string) => {
      if (/SELECT owner_org\s+FROM public\.apps/.test(text))
        return { rows: [{ owner_org: ORG_ID }] }
      if (text.startsWith('DELETE FROM public.apps'))
        order.push('delete app')
      return { rows: [] }
    })

    const response = await deleteApp(createContext(), APP_ID, { key: 'test-key', user_id: USER_ID } as any)

    expect(response.status).toBe(200)
    expect(mocks.expireSimulatorSessions).toHaveBeenCalledWith(expect.anything(), ORG_ID)
    expect(order).toEqual(['settle', 'delete app'])
    expect(pgQuery.mock.calls.filter(([text]) => /SELECT owner_org\s+FROM public\.apps/.test(text))).toHaveLength(1)
  })

  it('still deletes the app when the simulator owner lookup fails', async () => {
    pgQuery.mockImplementation(async (text) => {
      if (/SELECT owner_org\s+FROM public\.apps/.test(text))
        throw new Error('temporary lookup failure')
      return { rows: [] }
    })
    const response = await deleteApp(createContext(), APP_ID, { key: 'test-key', user_id: USER_ID } as any)
    expect(response.status).toBe(200)
    expect(mocks.expireSimulatorSessions).not.toHaveBeenCalled()
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'error settling simulator sessions' }))
    expect(pgQuery).toHaveBeenCalledWith(expect.stringMatching(/^DELETE FROM public\.apps\s+WHERE app_id = \$1$/), [APP_ID])
  })

  it('still deletes the app when simulator settlement fails', async () => {
    mocks.expireSimulatorSessions.mockRejectedValue(new Error('host down'))

    const response = await deleteApp(createContext(), APP_ID, { key: 'test-key', user_id: USER_ID } as any)

    expect(response.status).toBe(200)
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'error settling simulator sessions' }))
    expect(pgQuery).toHaveBeenCalledWith(expect.stringMatching(/^DELETE FROM public\.apps\s+WHERE app_id = \$1$/), [APP_ID])
  })
})
