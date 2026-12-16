import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getEnvMock } = vi.hoisted(() => ({ getEnvMock: vi.fn((_c: unknown, _key: string) => '') }))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({ getEnv: getEnvMock }))
vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn() }))

const { datafastApiUrl, DATAFAST_WEBSITE_ID, trackDatafastSignup } = await import('../supabase/functions/_backend/utils/datafast.ts')

const c = { get: () => 'request-id' } as any
const VISITOR = 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd'
const fetchMock = vi.fn()

describe('dataFast server-side tracking', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    getEnvMock.mockImplementation((_c, key) => key === 'DATAFAST_API_KEY' ? 'dft_token' : '')
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('adds the website to account-token URLs only', () => {
    expect(datafastApiUrl('payments', 'dft_token')).toBe(`https://datafa.st/api/v1/payments?websiteId=${DATAFAST_WEBSITE_ID}`)
    expect(datafastApiUrl('payments', 'df_key')).toBe('https://datafa.st/api/v1/payments')
  })

  it('records the signup goal for the visitor', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"status":"success"}', { status: 200 }))
    await expect(trackDatafastSignup(c, VISITOR, 'jane@example.com')).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`https://datafa.st/api/v1/goals?websiteId=${DATAFAST_WEBSITE_ID}`)
    expect(init.headers.Authorization).toBe('Bearer dft_token')
    expect(JSON.parse(init.body)).toEqual({ datafast_visitor_id: VISITOR, name: 'signup', metadata: { email: 'jane@example.com' } })
  })

  it('reports a refused or failed call as not recorded', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"status":"error"}', { status: 404 }))
    await expect(trackDatafastSignup(c, VISITOR, 'jane@example.com')).resolves.toBe(false)
    fetchMock.mockRejectedValueOnce(new Error('timeout'))
    await expect(trackDatafastSignup(c, VISITOR, 'jane@example.com')).resolves.toBe(false)
  })

  it.each([
    ['no visitor id', undefined, 'dft_token'],
    ['a malformed visitor id', 'bad id!', 'dft_token'],
    ['no API key', VISITOR, ''],
  ])('skips the call with %s', async (_label, visitorId, key) => {
    getEnvMock.mockImplementation((_c, name) => name === 'DATAFAST_API_KEY' ? key : '')
    await expect(trackDatafastSignup(c, visitorId, 'jane@example.com')).resolves.toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
