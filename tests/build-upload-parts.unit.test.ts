import { beforeEach, describe, expect, it, vi } from 'vitest'
import { abortBuildUploadParts, createBuildUploadParts } from '../backend/functions/_backend/public/build/upload_parts.ts'

const { rows, checkPermission, storedCredentials } = vi.hoisted(() => ({ rows: vi.fn(), checkPermission: vi.fn(), storedCredentials: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async () => rows(),
}))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission }))
vi.mock('../backend/functions/_backend/public/build/stored_credentials_access.ts', () => ({ ensureStoredCredentialsPermission: storedCredentials }))
vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>(),
  getEnv: (_c: unknown, name: string) => name === 'BUILDER_URL' ? 'https://builder.example.com' : 'builder-key',
}))

const c = { get: () => 'request-id', json: (body: unknown) => Response.json(body) } as any
const apikey = { key: 'k', user_id: 'user-1' } as any
const deadline = new Date(Date.now() + 600_000).toISOString()
const row = (over = {}) => ({ status: 'pending', upload_expires_at: deadline, uses_stored_credentials: false, ...over })
const session = { parts_url: 'https://builder.example.com/p/tok', part_size: 5242880, part_count: 3, concurrency: 16, expires_at: deadline }
const create = (size: unknown = 12_000_000) => createBuildUploadParts(c, 'job-1', 'com.example.app', size, apikey)
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ok', error => `${error.status} ${error.cause?.error}`)

describe('parallel build upload session', () => {
  const builder = vi.fn()
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', builder)
    rows.mockResolvedValue([row()])
    checkPermission.mockResolvedValue(true)
    builder.mockImplementation(async () => Response.json({ ...session, internal: 'secret' }))
  })

  it('passes the size and the upload deadline on, and only the known fields back', async () => {
    expect(await (await create()).json()).toEqual({ job_id: 'job-1', ...session })
    const [url, init] = builder.mock.calls[0]
    expect(url).toBe('https://builder.example.com/jobs/job-1/input-upload-parts')
    expect(init.headers['x-api-key']).toBe('builder-key')
    expect(JSON.parse(init.body)).toEqual({ size: 12_000_000, expires_at: deadline })
  })

  it.each([
    ['no permission', () => checkPermission.mockResolvedValue(false)],
    ['another owner\'s job', () => rows.mockResolvedValue([])],
    ['a started build', () => rows.mockResolvedValue([row({ status: 'running' })])],
    ['a closed upload window', () => rows.mockResolvedValue([row({ upload_expires_at: new Date(Date.now() - 1).toISOString() })])],
    ['missing right on stored credentials', () => {
      rows.mockResolvedValue([row({ uses_stored_credentials: true })])
      storedCredentials.mockRejectedValue(new Error('denied'))
    }],
  ])('refuses to open or end a session with %s', async (_name, arrange) => {
    arrange()
    await expect(create()).rejects.toThrow()
    await expect(abortBuildUploadParts(c, 'job-1', 'com.example.app', apikey)).rejects.toThrow()
    expect(builder).not.toHaveBeenCalled()
  })

  it('refuses a size that is not a positive integer', async () => {
    for (const size of [0, -1, 1.5, '12', null])
      expect(await codeOf(create(size))).toBe('400 invalid_size')
  })

  it('tells the client to use TUS with an older builder', async () => {
    for (const [status, expected] of [[404, '501 parallel_upload_unavailable'], [501, '501 parallel_upload_unavailable'], [409, '409 parallel_upload_refused'], [413, '413 parallel_upload_refused']] as const) {
      builder.mockImplementation(async () => new Response('x', { status }))
      expect(await codeOf(create())).toBe(expected)
    }
  })

  it('reports whether an ended session had completed', async () => {
    builder.mockImplementation(async () => Response.json({ completed: true }))
    expect(await (await abortBuildUploadParts(c, 'job-1', 'com.example.app', apikey)).json()).toEqual({ job_id: 'job-1', completed: true })
    expect(builder.mock.calls[0][1].method).toBe('DELETE')
  })
})
