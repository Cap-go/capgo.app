import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pgMocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  closeClient: vi.fn(async () => undefined),
  getDrizzleClient: vi.fn(),
  logPgError: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: pgMocks.getPgClient,
  closeClient: pgMocks.closeClient,
  getDrizzleClient: pgMocks.getDrizzleClient,
  logPgError: pgMocks.logPgError,
}))

import { generateChannelPreviewUrl, generatePreviewUrl, handlePreviewRequest } from '../supabase/functions/_backend/files/preview.ts'
import { deleteAppStatus, getAppStatus, setAppStatus } from '../supabase/functions/_backend/utils/appStatus.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '../supabase/functions/_backend/utils/deviceDataCollection.ts'
import { sendNotifOrgCached } from '../supabase/functions/_backend/utils/notifications.ts'
import { sendNotifToOrgMembersCached } from '../supabase/functions/_backend/utils/org_email_notifications.ts'

function createMemoryCache() {
  const store = new Map<string, Response>()
  const stats = { matches: 0, puts: 0, deletes: 0 }
  const cache = {
    async match(key: Request | string) {
      stats.matches++
      const url = typeof key === 'string' ? key : key.url
      return store.get(url)?.clone()
    },
    async put(key: Request | string, response: Response) {
      stats.puts++
      const url = typeof key === 'string' ? key : key.url
      store.set(url, response.clone())
    },
    async delete(key: Request | string) {
      stats.deletes++
      const url = typeof key === 'string' ? key : key.url
      return store.delete(url)
    },
  }
  return { cache, store, stats }
}

function createFakeR2Bucket(files: Record<string, string>) {
  return {
    get: vi.fn(async (key: string) => {
      const content = files[key]
      if (content === undefined)
        return null
      return {
        body: content,
        httpEtag: `"etag-${key}"`,
        arrayBuffer: async () => new TextEncoder().encode(content).buffer,
      }
    }),
  }
}

function makePreviewContext(options: {
  hostname: string
  path?: string
  bucket?: ReturnType<typeof createFakeR2Bucket>
  env?: Record<string, unknown>
}) {
  const path = options.path ?? '/index.html'
  const url = `https://${options.hostname}${path}`
  return {
    req: {
      url,
      path,
      header: (name: string) => {
        if (name.toLowerCase() === 'host')
          return options.hostname
        return undefined
      },
    },
    env: {
      ATTACHMENT_BUCKET: options.bucket ?? createFakeR2Bucket({ 'bundles/42/index.html': '<h1>hello</h1>' }),
      ...options.env,
    },
    get: () => undefined,
    set: () => {},
  } as any
}

function makeUtilContext(url = 'https://api.capgo.app/updates', env: Record<string, unknown> = {}) {
  return {
    req: {
      url,
      header: () => undefined,
    },
    env,
    get: () => undefined,
    set: () => {},
  } as any
}

describe('CacheHelper async resolution and preview PG client reuse', () => {
  const originalCaches = (globalThis as { caches?: unknown }).caches
  const originalEdgeRuntime = (globalThis as { EdgeRuntime?: unknown }).EdgeRuntime
  let mem: ReturnType<typeof createMemoryCache>
  let pendingBackgroundTasks: Promise<unknown>[]

  beforeEach(() => {
    mem = createMemoryCache()
    pendingBackgroundTasks = []
    ;(globalThis as { caches?: unknown }).caches = {
      default: mem.cache,
      open: async () => mem.cache,
    }
    ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = {
      waitUntil: (promise: unknown) => {
        // Guard against passing an uninvoked `async () => {}` callback to backgroundTask().
        expect(typeof (promise as Promise<unknown> | null | undefined)?.then).toBe('function')
        pendingBackgroundTasks.push(promise as Promise<unknown>)
      },
    }
    pgMocks.getPgClient.mockReset()
    pgMocks.closeClient.mockReset()
    pgMocks.closeClient.mockResolvedValue(undefined)
    pgMocks.getDrizzleClient.mockReset()
    pgMocks.logPgError.mockReset()
  })

  afterEach(() => {
    ;(globalThis as { caches?: unknown }).caches = originalCaches
    ;(globalThis as { EdgeRuntime?: unknown }).EdgeRuntime = originalEdgeRuntime
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  async function flushBackgroundTasks() {
    await Promise.all(pendingBackgroundTasks.splice(0))
  }

  describe('files/preview.ts', () => {
    it('reuses a single PG client on cold requests and hits Cache API for auth and bundle info on warm requests', async () => {
      const queries: string[] = []
      const fakePg = {
        query: vi.fn(async (sqlText: string) => {
          queries.push(sqlText)
          if (sqlText.includes('FROM public.apps WHERE app_id = $1'))
            return { rows: [{ row: { app_id: 'com.example.app', allow_preview: true } }] }
          if (sqlText.includes('FROM public.app_versions'))
            return { rows: [{ row: { id: 42, session_key: null, manifest_count: 1 } }] }
          if (sqlText.includes('FROM public.version_manifest'))
            return { rows: [{ row: { s3_path: 'bundles/42/index.html', file_name: 'index.html' } }] }
          return { rows: [] }
        }),
      }
      pgMocks.getPgClient.mockResolvedValue(fakePg)

      const bucket = createFakeR2Bucket({ 'bundles/42/index.html': '<h1>preview</h1>' })
      const previewHost = new URL(generatePreviewUrl('com.example.app', 42)!).hostname

      // Cold request: queries apps, app_versions, version_manifest via ONE PG client.
      const coldRes = await handlePreviewRequest(makePreviewContext({
        hostname: previewHost,
        path: '/index.html',
        bucket,
      }))
      await flushBackgroundTasks()

      expect(coldRes.status).toBe(200)
      expect(await coldRes.text()).toBe('<h1>preview</h1>')
      expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
      expect(pgMocks.closeClient).toHaveBeenCalledTimes(1)
      expect(queries).toHaveLength(3)
      // Both preview auth and bundle info (scoped by app_id + version_id) were written.
      expect(mem.stats.puts).toBe(2)
      const bundleCacheKey = [...mem.store.keys()].find(url => url.includes('/.preview-bundle'))
      expect(bundleCacheKey).toContain('app_id=com.example.app')
      expect(bundleCacheKey).toContain('version_id=42')

      // Warm request: preview auth + bundle info come from Cache API (only version_manifest hits DB).
      queries.length = 0
      pgMocks.getPgClient.mockClear()
      pgMocks.closeClient.mockClear()

      const warmRes = await handlePreviewRequest(makePreviewContext({
        hostname: previewHost,
        path: '/index.html',
        bucket,
      }))
      await flushBackgroundTasks()

      expect(warmRes.status).toBe(200)
      expect(await warmRes.text()).toBe('<h1>preview</h1>')
      expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
      expect(pgMocks.closeClient).toHaveBeenCalledTimes(1)
      expect(queries).toHaveLength(1)
      expect(queries[0]).toContain('FROM public.version_manifest')
      expect(mem.stats.puts).toBe(2)
    })

    async function expectCachedRejection(
      hostname: string,
      fakePg: { query: ReturnType<typeof vi.fn> },
      expectedMessage: string,
    ) {
      pgMocks.getPgClient.mockResolvedValue(fakePg)
      await expect(handlePreviewRequest(makePreviewContext({ hostname }))).rejects.toMatchObject({ message: expectedMessage })
      await flushBackgroundTasks()
      expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
      expect(pgMocks.closeClient).toHaveBeenCalledTimes(1)

      pgMocks.getPgClient.mockClear()
      pgMocks.closeClient.mockClear()
      fakePg.query.mockClear()

      await expect(handlePreviewRequest(makePreviewContext({ hostname }))).rejects.toMatchObject({ message: expectedMessage })
      expect(pgMocks.getPgClient).not.toHaveBeenCalled()
      expect(pgMocks.closeClient).not.toHaveBeenCalled()
      expect(fakePg.query).not.toHaveBeenCalled()
    }

    it('caches disabled preview auth with a short 5s TTL and skips Postgres on warm hits', async () => {
      const fakePg = {
        query: vi.fn(async (sqlText: string) => {
          if (sqlText.includes('FROM public.apps WHERE app_id = $1'))
            return { rows: [{ row: { app_id: 'com.example.locked', allow_preview: false } }] }
          return { rows: [] }
        }),
      }
      const lockedHost = new URL(generatePreviewUrl('com.example.locked', 99)!).hostname
      await expectCachedRejection(lockedHost, fakePg, 'Preview is disabled for this app')
      const authEntry = [...mem.store.entries()].find(([url]) => url.includes('/.preview-auth'))?.[1]
      expect(authEntry?.headers.get('cache-control')).toContain('s-maxage=5')
    })

    it('caches encrypted bundle rejections and does not cache transient missing-manifest states', async () => {
      const encPg = {
        query: vi.fn(async (sqlText: string) => {
          if (sqlText.includes('FROM public.apps WHERE app_id = $1'))
            return { rows: [{ row: { app_id: 'com.example.enc', allow_preview: true } }] }
          if (sqlText.includes('FROM public.app_versions'))
            return { rows: [{ row: { id: 88, session_key: 'iv:enc-key', manifest_count: 1 } }] }
          return { rows: [] }
        }),
      }
      const encHost = new URL(generatePreviewUrl('com.example.enc', 88)!).hostname
      await expectCachedRejection(
        encHost,
        encPg,
        'Encrypted bundles cannot be previewed. Upload an unencrypted bundle to use Capgo preview.',
      )

      const pendingPg = {
        query: vi.fn(async (sqlText: string) => {
          if (sqlText.includes('FROM public.apps WHERE app_id = $1'))
            return { rows: [{ row: { app_id: 'com.example.pending', allow_preview: true } }] }
          if (sqlText.includes('FROM public.app_versions'))
            return { rows: [{ row: { id: 91, session_key: null, manifest_count: 0 } }] }
          return { rows: [] }
        }),
      }
      pgMocks.getPgClient.mockResolvedValue(pendingPg)
      const pendingHost = new URL(generatePreviewUrl('com.example.pending', 91)!).hostname
      await expect(handlePreviewRequest(makePreviewContext({ hostname: pendingHost }))).rejects.toMatchObject({
        message: 'Bundle has no manifest and cannot be previewed',
      })
      await flushBackgroundTasks()
      expect([...mem.store.keys()].some(url => url.includes('version_id=91'))).toBe(false)
    })

    it('reuses a single PG client across 5 sequential queries on cold channel preview with case-insensitive app fallback', async () => {
      const queries: string[] = []
      const fakePg = {
        query: vi.fn(async (sqlText: string) => {
          queries.push(sqlText)
          if (sqlText.includes('FROM public.apps WHERE app_id = $1'))
            return { rows: [] }
          if (sqlText.includes('FROM public.apps WHERE app_id ILIKE $1'))
            return { rows: [{ row: { app_id: 'com.Example.App', allow_preview: true } }] }
          if (sqlText.includes('FROM public.channels'))
            return { rows: [{ row: { version: 77 } }] }
          if (sqlText.includes('FROM public.app_versions'))
            return { rows: [{ row: { id: 77, session_key: null, manifest_count: 1 } }] }
          if (sqlText.includes('FROM public.version_manifest'))
            return { rows: [{ row: { s3_path: 'bundles/77/index.html', file_name: 'index.html' } }] }
          return { rows: [] }
        }),
      }
      pgMocks.getPgClient.mockResolvedValue(fakePg)

      const bucket = createFakeR2Bucket({ 'bundles/77/index.html': '<h1>channel</h1>' })
      const channelHost = new URL(generateChannelPreviewUrl('com.example.app', 7)!).hostname
      const res = await handlePreviewRequest(makePreviewContext({
        hostname: channelHost,
        path: '/index.html',
        bucket,
      }))
      await flushBackgroundTasks()

      expect(res.status).toBe(200)
      expect(await res.text()).toBe('<h1>channel</h1>')
      expect(queries).toHaveLength(5)
      expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
      expect(pgMocks.closeClient).toHaveBeenCalledTimes(1)
    })
  })

  describe('utils/appStatus.ts', () => {
    it('reads, writes, and deletes app status through the Cache API without short-circuiting on helper.available', async () => {
      const c = makeUtilContext('https://api.capgo.app/updates')

      const miss = await getAppStatus(c, 'com.example.app')
      expect(miss.cacheHit).toBe(false)
      expect(miss.status).toBeNull()
      expect(mem.stats.matches).toBe(1)

      await setAppStatus(c, 'com.example.app', 'cloud', false, true, DEFAULT_DEVICE_DATA_COLLECTION)
      await flushBackgroundTasks()
      expect(mem.stats.puts).toBe(1)

      const hit = await getAppStatus(c, 'com.example.app')
      expect(hit).toEqual({
        status: 'cloud',
        allow_device_custom_id: false,
        block_provider_infra_requests: true,
        device_data_collection: DEFAULT_DEVICE_DATA_COLLECTION,
        cacheHit: true,
      })
      expect(mem.stats.matches).toBe(2)

      await deleteAppStatus(c, 'com.example.app')
      expect(mem.stats.deletes).toBe(1)

      const afterDelete = await getAppStatus(c, 'com.example.app')
      expect(afterDelete.cacheHit).toBe(false)
      expect(afterDelete.status).toBeNull()
    })
  })

  describe('utils/notifications.ts', () => {
    it('caches not-sendable notifications and skips DB queries on warm sendNotifOrgCached calls', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'))
      try {
        const recentDate = new Date()
        const selectMock = vi.fn(() => ({
          from: () => ({
            where: () => ({
              limit: () => Promise.resolve([{
                last_send_at: recentDate,
                last_send_at_exact: recentDate.toISOString(),
                total_send: 1,
              }]),
            }),
          }),
        }))
        const drizzleClient = { select: selectMock } as any
        pgMocks.getPgClient.mockResolvedValue({ query: vi.fn() })
        pgMocks.getDrizzleClient.mockReturnValue({})

        const c = makeUtilContext('https://api.capgo.app/stats')

        // Cold call: misses cache, queries DB, sees notification already sent this week, writes cache.
        const coldResult = await sendNotifOrgCached(
          c,
          'org:usage_limit',
          { app_id: 'com.example.app' },
          'org-1',
          'uniq-1',
          '0 0 * * 1',
          'owner@example.com',
          drizzleClient,
        )
        await flushBackgroundTasks()

        expect(coldResult).toBe(false)
        expect(selectMock).toHaveBeenCalledTimes(1)
        expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
        expect(mem.stats.puts).toBe(1)
        const cachedNotifRes = [...mem.store.values()][0]
        expect(cachedNotifRes?.headers.get('cache-control')).toContain('s-maxage=3600')

        // Warm call: hits Cache API and skips both drizzleClient and getPgClient.
        selectMock.mockClear()
        pgMocks.getPgClient.mockClear()

        const warmResult = await sendNotifOrgCached(
          c,
          'org:usage_limit',
          { app_id: 'com.example.app' },
          'org-1',
          'uniq-1',
          '0 0 * * 1',
          'owner@example.com',
          drizzleClient,
        )

        expect(warmResult).toBe(false)
        expect(selectMock).not.toHaveBeenCalled()
        expect(pgMocks.getPgClient).not.toHaveBeenCalled()
        expect(mem.stats.matches).toBe(2)
      }
      finally {
        vi.useRealTimers()
      }
    })
  })

  describe('utils/org_email_notifications.ts', () => {
    it('caches not-sendable org member notifications and skips DB queries on warm sendNotifToOrgMembersCached calls', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'))
      try {
        const recentDate = new Date()
        let selectCallCount = 0
        const selectMock = vi.fn(() => {
          selectCallCount++
          const callIndex = selectCallCount
          return {
            from: () => ({
              innerJoin: () => ({
                where: () => Promise.resolve([]),
              }),
              where: () => ({
                limit: () => {
                  // 1st query: orgs table (management_email + email_preferences)
                  if (callIndex === 1) {
                    return Promise.resolve([{
                      management_email: 'owner@example.com',
                      email_preferences: {},
                    }])
                  }
                  // 4th query: notifications table (recent send => throttled)
                  return Promise.resolve([{
                    last_send_at: recentDate,
                    last_send_at_exact: recentDate.toISOString(),
                    total_send: 1,
                  }])
                },
              }),
            }),
          }
        })
        const drizzleClient = { select: selectMock } as any
        pgMocks.getPgClient.mockResolvedValue({ query: vi.fn() })
        pgMocks.getDrizzleClient.mockReturnValue({})

        vi.stubEnv('BENTO_PUBLISHABLE_KEY', 'pub-test')
        vi.stubEnv('BENTO_SECRET_KEY', 'sec-test')
        vi.stubEnv('BENTO_SITE_UUID', 'site-test')
        const c = makeUtilContext('https://api.capgo.app/stats')

        // Cold call: resolves org + audience + notification state, writes cache.
        const coldResult = await sendNotifToOrgMembersCached(
          c,
          'org:usage_limit',
          'usage_limit',
          { app_id: 'com.example.app' },
          'org-2',
          'uniq-2',
          '0 0 * * 1',
          drizzleClient,
        )
        await flushBackgroundTasks()

        expect(coldResult).toBe(false)
        expect(selectMock).toHaveBeenCalledTimes(4)
        expect(pgMocks.getPgClient).toHaveBeenCalledTimes(1)
        expect(mem.stats.puts).toBe(1)
        const cachedOrgNotifRes = [...mem.store.values()][0]
        expect(cachedOrgNotifRes?.headers.get('cache-control')).toContain('s-maxage=3600')

        // Warm call: hits Cache API and skips all 4 DB queries + getPgClient.
        selectMock.mockClear()
        pgMocks.getPgClient.mockClear()

        const warmResult = await sendNotifToOrgMembersCached(
          c,
          'org:usage_limit',
          'usage_limit',
          { app_id: 'com.example.app' },
          'org-2',
          'uniq-2',
          '0 0 * * 1',
          drizzleClient,
        )

        expect(warmResult).toBe(false)
        expect(selectMock).not.toHaveBeenCalled()
        expect(pgMocks.getPgClient).not.toHaveBeenCalled()
        expect(mem.stats.matches).toBe(2)
      }
      finally {
        vi.useRealTimers()
      }
    })
  })
})
