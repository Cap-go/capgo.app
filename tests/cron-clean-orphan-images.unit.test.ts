import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const USER_ACTIVE = '11111111-1111-4111-8111-111111111111'
const USER_DELETED = '11111111-1111-4111-8111-111111111112'
const ORG_ACTIVE = '22222222-2222-4222-8222-222222222221'
const ORG_DELETED = '22222222-2222-4222-8222-222222222222'
const API_SECRET = 'test-orphan-cleanup-secret'

interface StoredObject {
  key: string
  lastModified: Date | null
}

function parsePgArray(raw: unknown): string[] {
  if (Array.isArray(raw))
    return raw.map(String)
  if (typeof raw !== 'string' || !raw.startsWith('{') || !raw.endsWith('}'))
    return []
  const inner = raw.slice(1, -1)
  if (!inner)
    return []
  return inner.split(',').map(s => s.replace(/^"|"$/g, '').replaceAll('\\"', '"').replaceAll('\\\\', '\\'))
}

function keysInDeleteXml(body: string) {
  return [...body.matchAll(/<Key>(.*?)<\/Key>/g)].map(match => match[1])
}

const mocks = vi.hoisted(() => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  s3Client: {
    listObjectsGrouped: vi.fn(),
    makeRequest: vi.fn(),
    deleteObject: vi.fn(),
  },
  db: {
    users: new Map<string, { id: string, image_url: string | null }>(),
    orgs: new Map<string, { id: string, logo: string | null }>(),
    apps: new Set<string>(),
    queries: [] as string[],
    enqueuedContinuations: [] as Array<{ queueName: string, message: unknown }>,
    failOnTable: null as null | 'users' | 'orgs' | 'apps' | 'pgmq',
  },
}))

vi.mock('@bradenmacdonald/s3-lite-client', () => ({
  S3Client: class {
    listObjectsGrouped = mocks.s3Client.listObjectsGrouped
    makeRequest = mocks.s3Client.makeRequest
    deleteObject = mocks.s3Client.deleteObject
  },
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: (...args: unknown[]) => mocks.cloudlog(...args),
  cloudlogErr: (...args: unknown[]) => mocks.cloudlogErr(...args),
  serializeError: (error: unknown) => error,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: (c: { env?: Record<string, unknown> } | undefined, key: string) => {
    const fromCtx = c?.env?.[key]
    if (typeof fromCtx === 'string')
      return fromCtx
    const defaults: Record<string, string> = {
      API_SECRET,
      ENV_NAME: 'capgo_api-prod',
      S3_BUCKET: 'capgo',
      S3_ENDPOINT: 'https://r2.example',
      S3_ACCESS_KEY_ID: 'key',
      S3_SECRET_ACCESS_KEY: 'secret',
    }
    return defaults[key] ?? ''
  },
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => mockPgClient(async (sql: string, params?: readonly unknown[]) => {
    mocks.db.queries.push(sql)
    if (sql.includes('FROM public.users')) {
      if (mocks.db.failOnTable === 'users')
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      const ids = parsePgArray(params?.[0])
      return { rows: ids.filter(id => mocks.db.users.has(id)).map(id => mocks.db.users.get(id)!) }
    }
    if (sql.includes('FROM public.orgs')) {
      if (mocks.db.failOnTable === 'orgs')
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      const ids = parsePgArray(params?.[0])
      return { rows: ids.filter(id => mocks.db.orgs.has(id)).map(id => mocks.db.orgs.get(id)!) }
    }
    if (sql.includes('FROM public.apps')) {
      if (mocks.db.failOnTable === 'apps')
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      const ids = parsePgArray(params?.[0])
      return { rows: ids.filter(id => mocks.db.apps.has(id)).map(id => ({ app_id: id })) }
    }
    if (sql.includes('pgmq.send')) {
      if (mocks.db.failOnTable === 'pgmq')
        throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
      const queueName = String(params?.[0] ?? '')
      const rawMsg = params?.[1]
      const message = typeof rawMsg === 'string' ? JSON.parse(rawMsg) : rawMsg
      mocks.db.enqueuedContinuations.push({ queueName, message })
      return { rows: [{ msg_id: 1n }] }
    }
    return { rows: [] }
  }),
  closeClient: () => {},
  withPgTransaction: async (pg: any, fn: (tx: any) => Promise<any>) => fn(pg),
}))

const {
  app,
  classifyImageObjectPath,
  getStaleOrgLogoPaths,
  isEligibleForOrphanCleanup,
  MAX_CONSECUTIVE_PAGE_ERRORS,
  MAX_CONTINUATIONS,
  ORPHAN_IMAGE_GRACE_MS,
  runWithDeadline,
} = await import('../backend/functions/_backend/triggers/cron_clean_orphan_images.ts')

function makeUuid(prefix: number, index: number): string {
  const hex = index.toString(16).padStart(12, '0')
  const p = prefix.toString(16).padStart(8, '0')
  return `${p}-0000-4000-8000-${hex}`
}

function createFakeR2Bucket(entries: StoredObject[]) {
  const stored = new Map<string, StoredObject>(entries.map(entry => [entry.key, entry]))
  const list = vi.fn(async (options?: { prefix?: string, limit?: number, cursor?: string }) => {
    const prefix = options?.prefix ?? ''
    const limit = options?.limit ?? 1_000
    const matching = [...stored.keys()].filter(key => key.startsWith(prefix)).sort()
    const start = options?.cursor ? matching.findIndex(key => key > options.cursor!) : 0
    const pageKeys = start < 0 ? [] : matching.slice(start, start + limit)
    const truncated = start >= 0 && start + pageKeys.length < matching.length
    return {
      objects: pageKeys.map(key => ({ key, uploaded: stored.get(key)!.lastModified })),
      delimitedPrefixes: [],
      ...(truncated ? { truncated: true as const, cursor: pageKeys.at(-1)! } : { truncated: false as const }),
    }
  })
  const del = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys])
      stored.delete(key)
  })
  return { bucket: { list, delete: del }, stored, list, delete: del }
}

function setupFakeS3Store(entries: StoredObject[]) {
  const stored = new Map<string, StoredObject>(entries.map(entry => [entry.key, entry]))
  mocks.s3Client.listObjectsGrouped.mockImplementation(async function* (options: { prefix?: string, pageSize?: number, maxResults?: number, continuationToken?: string }) {
    const prefix = options.prefix ?? ''
    const limit = options.maxResults ?? options.pageSize ?? 1_000
    const matching = [...stored.keys()].filter(key => key.startsWith(prefix)).sort()
    const start = options.continuationToken ? matching.findIndex(key => key > options.continuationToken!) : 0
    const pageKeys = start < 0 ? [] : matching.slice(start, start + limit)
    for (const key of pageKeys)
      yield { type: 'Object', key, lastModified: stored.get(key)!.lastModified ?? new Date(Number.NaN), size: 1 }
    const last = pageKeys.at(-1)
    return last && start + pageKeys.length < matching.length ? last : undefined
  })
  mocks.s3Client.makeRequest.mockImplementation(async (options: { payload: string }) => {
    for (const key of keysInDeleteXml(options.payload))
      stored.delete(key)
    return new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult></DeleteResult>')
  })
  mocks.s3Client.deleteObject.mockImplementation(async (key: string) => {
    stored.delete(key)
  })
  return stored
}

async function invokeCron(env: Record<string, unknown> = {}, body?: Record<string, unknown>) {
  return app.request('http://localhost/', {
    method: 'POST',
    headers: {
      apisecret: API_SECRET,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, env)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.db.users.clear()
  mocks.db.orgs.clear()
  mocks.db.apps.clear()
  mocks.db.queries.length = 0
  mocks.db.enqueuedContinuations.length = 0
  mocks.db.failOnTable = null
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('getStaleOrgLogoPaths', () => {
  it.concurrent.each([
    ['keeps the linked org logo file and skips folders', 'org/org-123/logo/current.png', [{ name: 'current.png', isFolder: false }, { name: 'older.png', isFolder: false }, { name: 'nested-folder', isFolder: true }], ['older.png']],
    ['treats signed logo URLs as the linked file path', 'https://example.supabase.co/storage/v1/object/sign/images/org/org-123/logo/facebook.com.png?token=abc', [{ name: 'facebook.com.png', isFolder: false }, { name: 'fallback.png', isFolder: false }], ['fallback.png']],
    ['decodes signed logo URLs before comparing file names', 'https://example.supabase.co/storage/v1/object/sign/images/org/org-123/logo/company%20logo.png?token=abc', [{ name: 'company logo.png', isFolder: false }, { name: 'fallback.png', isFolder: false }], ['fallback.png']],
    ['treats raw logo paths with a leading /images prefix as the linked file path', '/images/org/org-123/logo/current.png', [{ name: 'current.png', isFolder: false }, { name: 'older.png', isFolder: false }], ['older.png']],
    ['keeps active logo files whose literal name contains percent-encoded sequences', 'org/org-123/logo/company%20logo.png', [{ name: 'company%20logo.png', isFolder: false }, { name: 'older.png', isFolder: false }], ['older.png']],
    ['deletes all org logo files when no linked logo remains', null, [{ name: 'first.png', isFolder: false }, { name: 'second.png', isFolder: false }], ['first.png', 'second.png']],
  ] as const)('%s', (_name, linkedLogo, files, stale) => {
    expect(getStaleOrgLogoPaths('org-123', [...files], linkedLogo)).toEqual(stale.map(name => `org/org-123/logo/${name}`))
  })
})

describe('runWithDeadline', () => {
  it.concurrent('processes every item before the deadline with bounded concurrency', async () => {
    let active = 0
    let maxActive = 0
    const seen: number[] = []
    const started = await runWithDeadline([1, 2, 3, 4, 5], async (item) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, 1))
      seen.push(item)
      active--
    }, { concurrency: 2, deadline: Date.now() + 60_000 })

    expect(started).toBe(5)
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5])
    expect(maxActive).toBe(2)
  })

  it.concurrent('stops starting items once the deadline passes', async () => {
    let clock = 0
    const seen: number[] = []
    const started = await runWithDeadline([1, 2, 3, 4], async (item) => {
      seen.push(item)
      clock += 10
    }, { concurrency: 1, deadline: 15, now: () => clock })

    expect(started).toBe(2)
    expect(seen).toEqual([1, 2])
  })
})

describe('classifyImageObjectPath & isEligibleForOrphanCleanup', () => {
  it('classifies user avatars, org logos, app icons, and rejects unrecognized or unsafe paths', () => {
    expect(classifyImageObjectPath(`${USER_ACTIVE}/avatar.png`)).toEqual({
      kind: 'user_avatar',
      path: `${USER_ACTIVE}/avatar.png`,
      userId: USER_ACTIVE,
      isDirectFile: true,
    })
    expect(classifyImageObjectPath(`${USER_ACTIVE}/nested/avatar.png`)).toEqual({
      kind: 'user_avatar',
      path: `${USER_ACTIVE}/nested/avatar.png`,
      userId: USER_ACTIVE,
      isDirectFile: false,
    })
    expect(classifyImageObjectPath(`org/${ORG_ACTIVE}/logo/brand.png`)).toEqual({
      kind: 'org_logo',
      path: `org/${ORG_ACTIVE}/logo/brand.png`,
      orgId: ORG_ACTIVE,
      isDirectFile: true,
    })
    expect(classifyImageObjectPath(`org/${ORG_ACTIVE}/logo/nested/brand.png`)).toEqual({
      kind: 'org_logo',
      path: `org/${ORG_ACTIVE}/logo/nested/brand.png`,
      orgId: ORG_ACTIVE,
      isDirectFile: false,
    })
    expect(classifyImageObjectPath(`org/${ORG_ACTIVE}/com.example.app/icon`)).toEqual({
      kind: 'org_app',
      path: `org/${ORG_ACTIVE}/com.example.app/icon`,
      orgId: ORG_ACTIVE,
      appId: 'com.example.app',
    })
    expect(classifyImageObjectPath(`org/${ORG_ACTIVE}/stray.png`)).toEqual({
      kind: 'org_other',
      path: `org/${ORG_ACTIVE}/stray.png`,
      orgId: ORG_ACTIVE,
    })

    // Unrecognized / shared / unsafe paths must return null so they are never deleted.
    expect(classifyImageObjectPath('public/capgo.png')).toBeNull()
    expect(classifyImageObjectPath('bare.png')).toBeNull()
    expect(classifyImageObjectPath('not-a-uuid/avatar.png')).toBeNull()
    expect(classifyImageObjectPath('org/not-a-uuid/logo/a.png')).toBeNull()
    expect(classifyImageObjectPath('org/stray.png')).toBeNull()
    expect(classifyImageObjectPath(`${USER_ACTIVE}/../other.png`)).toBeNull()
    expect(classifyImageObjectPath(`${USER_ACTIVE}/avatar.png\0`)).toBeNull()
  })

  it('enforces the grace window fail-closed', () => {
    const now = Date.parse('2026-06-01T12:00:00.000Z')
    expect(isEligibleForOrphanCleanup(new Date(now - ORPHAN_IMAGE_GRACE_MS), now)).toBe(true)
    expect(isEligibleForOrphanCleanup(new Date(now - ORPHAN_IMAGE_GRACE_MS - 1), now)).toBe(true)
    expect(isEligibleForOrphanCleanup(new Date(now - ORPHAN_IMAGE_GRACE_MS + 1_000), now)).toBe(false)
    expect(isEligibleForOrphanCleanup(new Date(now + 60_000), now)).toBe(false)
    expect(isEligibleForOrphanCleanup(null, now)).toBe(false)
    expect(isEligibleForOrphanCleanup(new Date(Number.NaN), now)).toBe(false)
  })
})

describe('cron_clean_orphan_images handler', () => {
  const oldTime = new Date(Date.now() - ORPHAN_IMAGE_GRACE_MS * 2)
  const freshTime = new Date(Date.now() - 5 * 60 * 1000)

  it('deletes only verified orphans across user avatars, org logos, and app icons via R2 binding', async () => {
    mocks.db.users.set(USER_ACTIVE, {
      id: USER_ACTIVE,
      image_url: `https://example.supabase.co/storage/v1/object/sign/images/${USER_ACTIVE}/current%20avatar.png?token=xyz`,
    })
    mocks.db.orgs.set(ORG_ACTIVE, {
      id: ORG_ACTIVE,
      logo: `/images/org/${ORG_ACTIVE}/logo/current.png`,
    })
    mocks.db.apps.add('com.active.app')

    const r2 = createFakeR2Bucket([
      // Active user: keep linked + nested; delete stale direct avatar
      { key: `images/${USER_ACTIVE}/current avatar.png`, lastModified: oldTime },
      { key: `images/${USER_ACTIVE}/stale.png`, lastModified: oldTime },
      { key: `images/${USER_ACTIVE}/nested/keep.png`, lastModified: oldTime },
      // Deleted user: delete direct + nested
      { key: `images/${USER_DELETED}/orphan.png`, lastModified: oldTime },
      { key: `images/${USER_DELETED}/nested/orphan2.png`, lastModified: oldTime },
      // Active org: keep linked logo, active app icon, nested logo folder, direct stray file; delete stale logo & deleted app icon
      { key: `images/org/${ORG_ACTIVE}/logo/current.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/stale.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/sub/keep.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/com.active.app/icon`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/com.deleted.app/icon`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/com.deleted.app/extra/thumb.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/stray-keep.png`, lastModified: oldTime },
      // Deleted org: delete logo, app icon, and stray file
      { key: `images/org/${ORG_DELETED}/logo/orphan-logo.png`, lastModified: oldTime },
      { key: `images/org/${ORG_DELETED}/com.active.app/icon`, lastModified: oldTime },
      { key: `images/org/${ORG_DELETED}/stray.png`, lastModified: oldTime },
      // Unrecognized / public paths: never delete
      { key: 'images/public/capgo.png', lastModified: oldTime },
      { key: 'images/bare.png', lastModified: oldTime },
      { key: 'images/org/not-a-uuid/logo/keep.png', lastModified: oldTime },
    ])

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(200)
    expect(r2.list).toHaveBeenCalledTimes(1)
    expect(r2.delete).toHaveBeenCalledTimes(1)
    expect(mocks.s3Client.listObjectsGrouped).not.toHaveBeenCalled()
    expect(mocks.db.queries).toHaveLength(3)

    expect([...r2.stored.keys()].sort()).toEqual([
      `images/${USER_ACTIVE}/current avatar.png`,
      `images/${USER_ACTIVE}/nested/keep.png`,
      'images/bare.png',
      `images/org/${ORG_ACTIVE}/com.active.app/icon`,
      `images/org/${ORG_ACTIVE}/logo/current.png`,
      `images/org/${ORG_ACTIVE}/logo/sub/keep.png`,
      `images/org/${ORG_ACTIVE}/stray-keep.png`,
      'images/org/not-a-uuid/logo/keep.png',
      'images/public/capgo.png',
    ])
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)
  })

  it('protects newly uploaded objects within the grace window and objects without valid timestamps', async () => {
    const r2 = createFakeR2Bucket([
      { key: `images/${USER_DELETED}/recent-avatar.png`, lastModified: freshTime },
      { key: `images/org/${ORG_DELETED}/logo/recent-logo.png`, lastModified: freshTime },
      { key: `images/org/${ORG_ACTIVE}/com.onboarding.app/icon`, lastModified: freshTime },
      { key: `images/${USER_DELETED}/missing-timestamp.png`, lastModified: null },
      { key: `images/${USER_DELETED}/old-orphan.png`, lastModified: oldTime },
    ])

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(200)
    expect([...r2.stored.keys()].sort()).toEqual([
      `images/${USER_DELETED}/missing-timestamp.png`,
      `images/${USER_DELETED}/recent-avatar.png`,
      `images/org/${ORG_ACTIVE}/com.onboarding.app/icon`,
      `images/org/${ORG_DELETED}/logo/recent-logo.png`,
    ])
  })

  it('uses flat S3 fallback listing and batched DeleteObjects when ATTACHMENT_BUCKET is absent', async () => {
    mocks.db.users.set(USER_ACTIVE, { id: USER_ACTIVE, image_url: `${USER_ACTIVE}/active.png` })
    mocks.db.orgs.set(ORG_ACTIVE, { id: ORG_ACTIVE, logo: `org/${ORG_ACTIVE}/logo/active.png` })

    const stored = setupFakeS3Store([
      { key: `images/${USER_ACTIVE}/active.png`, lastModified: oldTime },
      { key: `images/${USER_ACTIVE}/stale.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/active.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/stale.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/com.gone.app/icon`, lastModified: oldTime },
    ])

    const res = await invokeCron({})
    expect(res.status).toBe(200)
    expect(mocks.s3Client.listObjectsGrouped).toHaveBeenCalledTimes(1)
    expect(mocks.s3Client.listObjectsGrouped).toHaveBeenCalledWith({
      prefix: 'images/',
      pageSize: 1_000,
      maxResults: 1_000,
      continuationToken: undefined,
    })
    expect(mocks.s3Client.makeRequest).toHaveBeenCalledTimes(1)
    expect([...stored.keys()].sort()).toEqual([
      `images/${USER_ACTIVE}/active.png`,
      `images/org/${ORG_ACTIVE}/logo/active.png`,
    ])
  })

  it('paginates across >1,000 accounts and cleans objects past #1,000 without starvation', async () => {
    const entries: StoredObject[] = []
    for (let i = 0; i < 1_250; i++) {
      const uid = makeUuid(1, i)
      const oid = makeUuid(2, i)
      if (i % 2 === 0) {
        mocks.db.users.set(uid, { id: uid, image_url: `${uid}/keep.png` })
        entries.push({ key: `images/${uid}/keep.png`, lastModified: oldTime })
      }
      entries.push({ key: `images/${uid}/orphan.png`, lastModified: oldTime })

      if (i % 2 === 0) {
        mocks.db.orgs.set(oid, { id: oid, logo: `org/${oid}/logo/keep.png` })
        entries.push({ key: `images/org/${oid}/logo/keep.png`, lastModified: oldTime })
      }
      entries.push({ key: `images/org/${oid}/com.orphan.${i}/icon`, lastModified: oldTime })
    }

    const r2 = createFakeR2Bucket(entries)
    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(200)

    // 3,750 objects -> 4 flat R2 list pages, 4 batch deletes, <= 3 DB queries/page.
    expect(r2.list).toHaveBeenCalledTimes(4)
    expect(r2.delete).toHaveBeenCalledTimes(4)
    expect(mocks.db.queries.length).toBeLessThanOrEqual(12)

    // Every single orphan past account #1,000 must be deleted, and every active image must remain.
    expect(r2.stored.size).toBe(1_250) // 625 active user avatars + 625 active org logos
    expect(r2.stored.has(`images/${makeUuid(1, 1249)}/orphan.png`)).toBe(false)
    expect(r2.stored.has(`images/org/${makeUuid(2, 1249)}/com.orphan.1249/icon`)).toBe(false)
    expect(r2.stored.has(`images/${makeUuid(1, 1248)}/keep.png`)).toBe(true)
    expect(r2.stored.has(`images/org/${makeUuid(2, 1248)}/logo/keep.png`)).toBe(true)
  })

  it('enqueues a pgmq cursor continuation when budget expires and resumes cleanly on the next run', async () => {
    const entries: StoredObject[] = Array.from({ length: 1_500 }, (_, i) => ({
      key: `images/${makeUuid(1, i)}/orphan.png`,
      lastModified: oldTime,
    }))
    const r2 = createFakeR2Bucket(entries)

    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const originalDelete = r2.bucket.delete
    r2.bucket.delete = vi.fn(async (keys: string | string[]) => {
      await originalDelete(keys)
      // Simulate spending the 10s run budget right after page 1 deletes.
      now += 11_000
    })

    const run1 = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(run1.status).toBe(200)
    expect(r2.stored.size).toBe(500)
    expect(mocks.db.enqueuedContinuations).toHaveLength(1)
    expect(mocks.db.enqueuedContinuations[0]).toEqual({
      queueName: 'cron_clean_orphan_images',
      message: {
        function_name: 'cron_clean_orphan_images',
        function_type: 'cloudflare',
        payload: {
          cursor: `images/${makeUuid(1, 999)}/orphan.png`,
          continuation: 1,
        },
      },
    })

    // Second run resumes from the queued cursor and drains the remaining 500 objects.
    mocks.db.enqueuedContinuations.length = 0
    const payload = { cursor: `images/${makeUuid(1, 999)}/orphan.png`, continuation: 1 }
    const run2 = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket }, payload)
    expect(run2.status).toBe(200)
    expect(r2.stored.size).toBe(0)
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)
  })

  it('still enqueues a continuation when page 1 exhausts the budget before deletion while cursor is null', async () => {
    const entries: StoredObject[] = [
      { key: `images/${makeUuid(1, 9999)}/orphan.png`, lastModified: oldTime },
    ]
    const r2 = createFakeR2Bucket(entries)

    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const originalList = r2.bucket.list
    r2.bucket.list = vi.fn(async (options?: { prefix?: string, cursor?: string, limit?: number }) => {
      const result = await originalList(options)
      // Simulate page 1 listing + DB lookups exceeding the 10s budget before delete.
      now += 11_000
      return result
    })

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(200)
    expect(r2.delete).not.toHaveBeenCalled()
    expect(r2.stored.size).toBe(1)
    expect(mocks.db.enqueuedContinuations).toEqual([
      {
        queueName: 'cron_clean_orphan_images',
        message: {
          function_name: 'cron_clean_orphan_images',
          function_type: 'cloudflare',
          payload: {
            cursor: null,
            continuation: 1,
          },
        },
      },
    ])
  })

  it('stops re-enqueueing once MAX_CONTINUATIONS is reached', async () => {
    const entries: StoredObject[] = Array.from({ length: 1_200 }, (_, i) => ({
      key: `images/${makeUuid(1, i)}/orphan.png`,
      lastModified: oldTime,
    }))
    const r2 = createFakeR2Bucket(entries)

    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const originalDelete = r2.bucket.delete
    r2.bucket.delete = vi.fn(async (keys: string | string[]) => {
      await originalDelete(keys)
      now += 11_000
    })

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket }, {
      cursor: `images/${makeUuid(1, 0)}/orphan.png`,
      continuation: MAX_CONTINUATIONS,
    })
    expect(res.status).toBe(200)
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)
  })

  it('never deletes active or unverified images when the DB connection drops mid-scan', async () => {
    mocks.db.users.set(USER_ACTIVE, { id: USER_ACTIVE, image_url: `${USER_ACTIVE}/active.png` })
    mocks.db.orgs.set(ORG_ACTIVE, { id: ORG_ACTIVE, logo: `org/${ORG_ACTIVE}/logo/active.png` })
    mocks.db.apps.add('com.active.app')

    // Case 1: users lookup drops -> 0 user images touched; independently verified org orphan still cleaned.
    mocks.db.failOnTable = 'users'
    const r2UsersFail = createFakeR2Bucket([
      { key: `images/${USER_ACTIVE}/active.png`, lastModified: oldTime },
      { key: `images/${USER_DELETED}/orphan.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/active.png`, lastModified: oldTime },
      { key: `images/org/${ORG_DELETED}/logo/orphan.png`, lastModified: oldTime },
    ])
    const res1 = await invokeCron({ ATTACHMENT_BUCKET: r2UsersFail.bucket })
    expect(res1.status).toBe(200)
    expect([...r2UsersFail.stored.keys()].sort()).toEqual([
      `images/${USER_ACTIVE}/active.png`,
      `images/${USER_DELETED}/orphan.png`,
      `images/org/${ORG_ACTIVE}/logo/active.png`,
    ])

    // Case 2: orgs lookup drops -> verified user orphan deleted, 0 org images touched.
    mocks.db.failOnTable = 'orgs'
    const r2OrgsFail = createFakeR2Bucket([
      { key: `images/${USER_ACTIVE}/active.png`, lastModified: oldTime },
      { key: `images/${USER_DELETED}/orphan.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/active.png`, lastModified: oldTime },
      { key: `images/org/${ORG_DELETED}/logo/orphan.png`, lastModified: oldTime },
    ])
    const res2 = await invokeCron({ ATTACHMENT_BUCKET: r2OrgsFail.bucket })
    expect(res2.status).toBe(200)
    expect([...r2OrgsFail.stored.keys()].sort()).toEqual([
      `images/${USER_ACTIVE}/active.png`,
      `images/org/${ORG_ACTIVE}/logo/active.png`,
      `images/org/${ORG_DELETED}/logo/orphan.png`,
    ])

    // Case 3: apps lookup drops -> active app icon is NOT deleted!
    mocks.db.failOnTable = 'apps'
    const r2AppsFail = createFakeR2Bucket([
      { key: `images/org/${ORG_ACTIVE}/com.active.app/icon`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/com.deleted.app/icon`, lastModified: oldTime },
    ])
    const res3 = await invokeCron({ ATTACHMENT_BUCKET: r2AppsFail.bucket })
    expect(res3.status).toBe(200)
    expect(r2AppsFail.delete).not.toHaveBeenCalled()
    expect(r2AppsFail.stored.size).toBe(2)
  })

  it('handles storage list/delete failures and non-advancing cursors cleanly without crashing', async () => {
    // Storage list failure
    const failingListBucket = {
      list: vi.fn().mockRejectedValue(new Error('R2 temporary outage')),
      delete: vi.fn(),
    }
    const res1 = await invokeCron({ ATTACHMENT_BUCKET: failingListBucket })
    expect(res1.status).toBe(200)
    expect(failingListBucket.delete).not.toHaveBeenCalled()
    expect(mocks.cloudlogErr).toHaveBeenCalled()

    // Non-advancing cursor guard
    const stuckBucket = {
      list: vi.fn().mockResolvedValue({
        objects: [{ key: `images/${USER_DELETED}/a.png`, uploaded: oldTime }],
        delimitedPrefixes: [],
        truncated: true as const,
        cursor: 'stuck-cursor',
      }),
      delete: vi.fn().mockResolvedValue(undefined),
    }
    const res2 = await invokeCron({ ATTACHMENT_BUCKET: stuckBucket }, { cursor: 'stuck-cursor', continuation: 0 })
    expect(res2.status).toBe(200)
    expect(stuckBucket.list).toHaveBeenCalledTimes(1)
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)

    // Single bad page delete failure advances past the bad page and still cleans subsequent org pages
    const page1And2Bucket = {
      list: vi.fn()
        .mockResolvedValueOnce({
          objects: [{ key: `images/${USER_DELETED}/bad.png`, uploaded: oldTime }],
          delimitedPrefixes: [],
          truncated: true as const,
          cursor: 'page-1-cursor',
        })
        .mockResolvedValueOnce({
          objects: [{ key: `images/org/${ORG_DELETED}/logo/orphan.png`, uploaded: oldTime }],
          delimitedPrefixes: [],
          truncated: false as const,
        }),
      delete: vi.fn()
        .mockRejectedValueOnce(new Error('R2 delete 503 on bad page'))
        .mockResolvedValueOnce(undefined),
    }
    const res3 = await invokeCron({ ATTACHMENT_BUCKET: page1And2Bucket })
    expect(res3.status).toBe(200)
    expect(page1And2Bucket.list).toHaveBeenCalledTimes(2)
    expect(page1And2Bucket.delete).toHaveBeenCalledTimes(2)
    expect(page1And2Bucket.delete).toHaveBeenNthCalledWith(2, [`images/org/${ORG_DELETED}/logo/orphan.png`])

    // Sustained outage stops after MAX_CONSECUTIVE_PAGE_ERRORS without enqueueing continuation
    let consecutivePageIndex = 0
    const sustainedFailureBucket = {
      list: vi.fn().mockImplementation(async () => ({
        objects: [{ key: `images/${USER_DELETED}/bad-${consecutivePageIndex}.png`, uploaded: oldTime }],
        delimitedPrefixes: [],
        truncated: true as const,
        cursor: `cursor-${++consecutivePageIndex}`,
      })),
      delete: vi.fn().mockRejectedValue(new Error('R2 outage')),
    }
    const res4 = await invokeCron({ ATTACHMENT_BUCKET: sustainedFailureBucket })
    expect(res4.status).toBe(200)
    expect(sustainedFailureBucket.list).toHaveBeenCalledTimes(MAX_CONSECUTIVE_PAGE_ERRORS)
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)
  })

  it('returns 500 when enqueueing a continuation fails so pgmq retries from the same cursor', async () => {
    const entries: StoredObject[] = Array.from({ length: 1_500 }, (_, i) => ({
      key: `images/${makeUuid(1, i)}/orphan.png`,
      lastModified: oldTime,
    }))
    const r2 = createFakeR2Bucket(entries)
    mocks.db.failOnTable = 'pgmq'

    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const originalDelete = r2.bucket.delete
    r2.bucket.delete = vi.fn(async (keys: string | string[]) => {
      await originalDelete(keys)
      now += 11_000
    })

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(500)
    expect(mocks.db.enqueuedContinuations).toHaveLength(0)
  })

  it('preserves active images whose literal filename contains percent-encoded characters like %20', async () => {
    mocks.db.users.set(USER_ACTIVE, {
      id: USER_ACTIVE,
      image_url: `${USER_ACTIVE}/my%20avatar.png`,
    })
    mocks.db.orgs.set(ORG_ACTIVE, {
      id: ORG_ACTIVE,
      logo: `org/${ORG_ACTIVE}/logo/brand%20logo.png`,
    })

    const r2 = createFakeR2Bucket([
      { key: `images/${USER_ACTIVE}/my%20avatar.png`, lastModified: oldTime },
      { key: `images/${USER_ACTIVE}/stale.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/brand%20logo.png`, lastModified: oldTime },
      { key: `images/org/${ORG_ACTIVE}/logo/stale.png`, lastModified: oldTime },
    ])

    const res = await invokeCron({ ATTACHMENT_BUCKET: r2.bucket })
    expect(res.status).toBe(200)
    expect([...r2.stored.keys()].sort()).toEqual([
      `images/${USER_ACTIVE}/my%20avatar.png`,
      `images/org/${ORG_ACTIVE}/logo/brand%20logo.png`,
    ])
  })
})
