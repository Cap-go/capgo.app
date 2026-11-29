import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const retryGetMock = vi.fn()
const createStatsBandwidthMock = vi.fn()
const queryMock = vi.fn()
const closeClientMock = vi.fn()
const getPgClientMock = vi.fn(() => ({ query: queryMock }))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    getRuntimeKey: () => 'workerd',
  }
})

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: () => Promise.resolve(),
  sendDiscordAlert: () => Promise.resolve(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getAppOwnerPostgres: vi.fn(),
  getDatabaseURL: vi.fn(() => 'postgres://test'),
  getDrizzleClient: vi.fn(() => ({})),
  getPgClient: getPgClientMock,
}))

vi.mock('../supabase/functions/_backend/files/retry.ts', () => ({
  DEFAULT_RETRY_PARAMS: {},
  RetryBucket: class RetryBucketMock {
    constructor() { }
    get() {
      return retryGetMock()
    }
  },
}))

vi.mock('../supabase/functions/_backend/utils/stats.ts', () => ({
  createStatsBandwidth: createStatsBandwidthMock,
}))

function createR2Object(size: number, range?: R2Range): R2ObjectBody {
  return {
    body: new Response('bundle bytes').body,
    checksums: {},
    customMetadata: {},
    etag: 'etag',
    httpEtag: '"etag"',
    httpMetadata: {},
    key: 'orgs/test-org/apps/com.test.app/bundle.zip',
    range,
    size,
    uploaded: new Date(),
    version: 'version',
    writeHttpMetadata(headers: Headers) {
      headers.set('content-type', 'application/zip')
    },
  } as R2ObjectBody
}

async function createFilesApp(routePrefix: string) {
  const { app: files } = await import('../supabase/functions/_backend/files/files.ts')
  const { createAllCatch, createHono } = await import('../supabase/functions/_backend/utils/hono.ts')
  const { version } = await import('../supabase/functions/_backend/utils/version.ts')

  const appGlobal = createHono('files', version)
  appGlobal.route(routePrefix, files)
  createAllCatch(appGlobal, 'files')
  return appGlobal
}

describe('files bandwidth tracking', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    queryMock.mockResolvedValue({ rows: [] })
    // No cutover: the handler counts every read it serves. getEnv reads
    // process.env under Node (hono's env() sees no Workers runtime).
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', '')
    globalThis.caches = {
      default: {
        match: async (request: Request) => {
          if (new URL(request.url).pathname.startsWith('/deleted/'))
            return null
          return null
        },
        put: async () => { },
      },
    } as any
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    // Also when an assertion failed mid-test: the next test must not inherit a fake clock.
    vi.useRealTimers()
  })

  it('calculates full object bytes when Cloudflare returns an empty range shape', async () => {
    const { calculateBytesTransferred } = await import('../supabase/functions/_backend/files/files.ts')

    expect(calculateBytesTransferred(3_478_395, { suffix: undefined } as unknown as R2Range)).toBe(3_478_395)
  })

  it('tracks bandwidth for file-worker reads with the calculated object size', async () => {
    retryGetMock.mockResolvedValue(createR2Object(3_478_395, { suffix: undefined } as unknown as R2Range))
    const appGlobal = await createFilesApp('/files')

    const response = await appGlobal.fetch(
      new Request('http://localhost/files/read/attachments/orgs/test-org/apps/com.test.app/bundle.zip?device_id=device-1'),
      { ATTACHMENT_BUCKET: {} },
      { waitUntil: () => { } } as any,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('3478395')
    expect(createStatsBandwidthMock).toHaveBeenCalledWith(
      expect.anything(),
      'device-1',
      'com.test.app',
      3_478_395,
    )
  })

  it('does not track bandwidth for cached HEAD reads', async () => {
    globalThis.caches = {
      default: {
        match: async (request: Request) => {
          if (new URL(request.url).pathname.startsWith('/deleted/'))
            return null
          return new Response(null, {
            headers: {
              'cache-control': 'public, max-age=3600',
              'content-length': '3478395',
            },
          })
        },
        put: async () => { },
      },
    } as any
    const appGlobal = await createFilesApp('/files')

    const response = await appGlobal.fetch(
      new Request('http://localhost/files/read/attachments/orgs/test-org/apps/com.test.app/bundle.zip?device_id=device-1', {
        method: 'HEAD',
      }),
      { ATTACHMENT_BUCKET: {} },
      { waitUntil: () => { } } as any,
    )

    expect(response.status).toBe(200)
    expect(createStatsBandwidthMock).not.toHaveBeenCalled()
  })

  it.each([
    ['unix seconds', '1700000000'],
    ['ISO', '2023-11-14T22:13:20Z'],
  ])('leaves bandwidth to Logpush after a cutover in %s', async (_label, cutover) => {
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', cutover)
    retryGetMock.mockResolvedValue(createR2Object(3_478_395, { suffix: undefined } as unknown as R2Range))
    const appGlobal = await createFilesApp('/files')

    const response = await appGlobal.fetch(
      new Request('http://localhost/files/read/attachments/orgs/test-org/apps/com.test.app/bundle.zip?device_id=device-1'),
      { ATTACHMENT_BUCKET: {} },
      { waitUntil: () => { } } as any,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('3478395')
    expect(createStatsBandwidthMock).not.toHaveBeenCalled()
  })

  it('counts in the request only before the shared cutover instant', async () => {
    const { countsFileBandwidthInRequest } = await import('../supabase/functions/_backend/files/files.ts')
    const context = { env: {}, req: { path: '/files/read/attachments/orgs/o/apps/a/x.zip' } } as any
    const cutoverMs = Date.UTC(2026, 11, 1)
    expect(countsFileBandwidthInRequest(context, cutoverMs)).toBe(true)
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', '2026-12-01T00:00:00Z')
    expect(countsFileBandwidthInRequest(context, cutoverMs - 1)).toBe(true)
    expect(countsFileBandwidthInRequest(context, cutoverMs)).toBe(false)
    // Rollback: UNTIL set, FROM kept. The handler counts again one minute after UNTIL.
    const untilMs = cutoverMs + 3_600_000
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_UNTIL', new Date(untilMs).toISOString())
    expect(countsFileBandwidthInRequest(context, untilMs)).toBe(false)
    expect(countsFileBandwidthInRequest(context, untilMs + 10 * 60_000 - 1)).toBe(false)
    expect(countsFileBandwidthInRequest(context, untilMs + 10 * 60_000)).toBe(true)
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_UNTIL', '')
    // A FROM still ahead: the handler counts.
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', '2100-01-01T00:00:00Z')
    expect(countsFileBandwidthInRequest(context, cutoverMs)).toBe(true)
    // Invalid: same as unset.
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', 'logpush')
    expect(countsFileBandwidthInRequest(context, cutoverMs)).toBe(true)
  })

  it('keeps counting routes the Logpush job never ships, whatever the cutover', async () => {
    const { countsFileBandwidthInRequest } = await import('../supabase/functions/_backend/files/files.ts')
    const cutoverMs = Date.UTC(2026, 11, 1)
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', new Date(cutoverMs).toISOString())
    const at = (path: string) => countsFileBandwidthInRequest({ env: {}, req: { path } } as any, cutoverMs + 1)
    expect(at('/files/upload/attachments/orgs/o/apps/a/bundle.zip')).toBe(true)
    expect(at('/private/files/upload/attachments/orgs/o/apps/a/bundle.zip')).toBe(true)
    expect(at('/files/read/attachments/orgs/o/apps/a/bundle.zip')).toBe(false)
    expect(at('/private/files/read/attachments/orgs/o/apps/a/bundle.zip')).toBe(false)
  })

  it('judges the cutover on when the read started, not when its bytes were sent', async () => {
    const { countsFileBandwidthInRequest, markReadStart } = await import('../supabase/functions/_backend/files/files.ts')
    const cutoverMs = Date.UTC(2026, 11, 1)
    const untilMs = cutoverMs + 3_600_000
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_FROM', new Date(cutoverMs).toISOString())
    vi.stubEnv('FILES_BANDWIDTH_LOGPUSH_UNTIL', new Date(untilMs).toISOString())
    const readPath = '/files/read/attachments/orgs/o/apps/a/x.zip'
    const context = { env: {}, req: { path: readPath, raw: new Request('https://example.com/files/read/x') } } as any
    // The read starts 1 ms before UNTIL (the replay counts it by its edge start)...
    vi.useFakeTimers({ now: untilMs - 1 })
    await markReadStart(context, async () => {})
    // ...and its bytes finish 15 minutes later, past UNTIL + grace, when Date.now() alone would say
    // the handler counts it: the saved start keeps it the replay's.
    vi.setSystemTime(untilMs + 15 * 60_000)
    expect(countsFileBandwidthInRequest(context, Date.now())).toBe(true)
    expect(countsFileBandwidthInRequest(context)).toBe(false)
    // A read whose worker start lags its edge start by 5 minutes (far beyond any dispatch delay) is still inside the grace.
    vi.setSystemTime(untilMs + 5 * 60_000)
    const lagged = { env: {}, req: { path: readPath, raw: new Request('https://example.com/files/read/z') } } as any
    await markReadStart(lagged, async () => {})
    expect(countsFileBandwidthInRequest(lagged)).toBe(false)
    // A read that starts after the grace is the handler's.
    vi.setSystemTime(untilMs + 10 * 60_000)
    const later = { env: {}, req: { path: readPath, raw: new Request('https://example.com/files/read/y') } } as any
    await markReadStart(later, async () => {})
    expect(countsFileBandwidthInRequest(later)).toBe(true)
  })

  it('keeps range response headers finite when suffix is present but empty', async () => {
    retryGetMock.mockResolvedValue(createR2Object(3_478_395, { offset: 0, length: 100, suffix: undefined } as unknown as R2Range))
    const appGlobal = await createFilesApp('/files')

    const response = await appGlobal.fetch(
      new Request('http://localhost/files/read/attachments/orgs/test-org/apps/com.test.app/bundle.zip?device_id=device-1', {
        headers: { range: 'bytes=0-99' },
      }),
      { ATTACHMENT_BUCKET: {} },
      { waitUntil: () => { } } as any,
    )

    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe('bytes 0-99/3478395')
    expect(response.headers.get('content-length')).toBe('100')
    expect(createStatsBandwidthMock).toHaveBeenCalledWith(
      expect.anything(),
      'device-1',
      'com.test.app',
      100,
    )
  })
})
