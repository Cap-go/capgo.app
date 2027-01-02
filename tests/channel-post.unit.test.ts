import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChannelAlreadyExistsError } from '../backend/functions/_backend/utils/channel_insert.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const TEST_ORG_ID = '00000000-0000-4000-8000-000000000099'

const updateOrCreateChannel = vi.fn()
const checkPermission = vi.fn()
const checkPermissionPg = vi.fn()
const assertCanPromoteChannelInTransaction = vi.fn()
const setChannelInTransaction = vi.fn()
const adminQuery = vi.fn()
const isValidAppId = vi.fn()
const getPgClient = vi.fn()
const getPgExecutor = vi.fn()
const closeClient = vi.fn()
const logPgError = vi.fn()
const transactionEvents: string[] = []
const dbClientQuery = vi.fn()
const dbClient = Object.assign(mockPgClient(dbClientQuery), {
  release: vi.fn(),
})
// Service connection: plain queries on the handler's client, transactions on a checkout.
const pgClient = Object.assign(mockPgClient(adminQuery), {
  connect: vi.fn(),
})
const pgSession = {}

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  quickError: (status: number, error: string, message: string, details: Record<string, unknown> = {}) => {
    const issue = new Error(message)
    ;(issue as Error & { status?: number, cause?: unknown }).status = status
    ;(issue as Error & { status?: number, cause?: unknown }).cause = { error, ...details }
    throw issue
  },
  simpleError: (error: string, message: string, details: Record<string, unknown> = {}) => {
    const issue = new Error(message)
    ;(issue as Error & { cause?: unknown }).cause = { error, ...details }
    throw issue
  },
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission,
  checkPermissionPg,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async () => ({
  ...(await import('./helpers/pg-checkout-release-mocks.ts')),
  closeClient,
  getPgExecutor,
  getPgClient,
  logPgError,
}))

vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  updateOrCreateChannel,
}))

vi.mock('../backend/functions/_backend/public/bundle/set_channel.ts', () => ({
  assertCanPromoteChannelInTransaction,
  setChannelInTransaction,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    isInternalVersionName: (version: string) => version === 'builtin' || version === 'unknown',
    isValidAppId,
  }
})

function buildAdminChain(body: {
  existingChannelId?: number | null
  existingChannelVersion?: number | null
  existingRolloutVersion?: number | null
  existingChannelPublic?: boolean
  ownerOrg?: string
  versionId?: number | null
  versionError?: Error | { message: string } | null
  versionQueries?: Array<[string, readonly unknown[]]>
  fromCalls?: string[]
} = {}) {
  return async (text: string, values: readonly unknown[] = []) => {
    if (text.includes('FROM public.apps')) {
      body.fromCalls?.push('apps')
      return { rowCount: 1, rows: [{ owner_org: body.ownerOrg ?? TEST_ORG_ID }] }
    }

    if (text.includes('FROM public.channels')) {
      body.fromCalls?.push('channels')
      const rows = body.existingChannelId == null
        ? []
        : [{
            id: BigInt(body.existingChannelId),
            version: body.existingChannelVersion != null ? BigInt(body.existingChannelVersion) : null,
            rollout_version: body.existingRolloutVersion != null ? BigInt(body.existingRolloutVersion) : null,
            public: body.existingChannelPublic ?? false,
            paused_at: null,
          }]
      return { rowCount: rows.length, rows }
    }

    if (text.includes('FROM public.app_versions')) {
      body.fromCalls?.push('app_versions')
      body.versionQueries?.push([text, values])
      if (body.versionError)
        throw body.versionError instanceof Error ? body.versionError : new Error(body.versionError.message)
      const rows = body.versionId === null ? [] : [{ id: BigInt(body.versionId ?? 123) }]
      return { rowCount: rows.length, rows }
    }

    throw new Error(`Unexpected admin query: ${text}`)
  }
}

function apiKey() {
  return { user_id: 'user-test', key: 'capg-key' } as any
}

function context() {
  return {
    get: vi.fn((key: string) => {
      if (key === 'auth')
        return { authType: 'apikey', userId: 'user-test', apikey: apiKey() }
      if (key === 'requestId')
        return 'channel-post-test'
      return undefined
    }),
    json: vi.fn().mockReturnValue({ ok: true }),
  } as any
}

function configureTransaction(versionId: number | null = 123, existingChannelId: number | null = null) {
  dbClientQuery.mockImplementation(async (statement: string) => {
    if (statement === 'BEGIN') {
      transactionEvents.push('begin')
      return { rowCount: 0, rows: [] }
    }
    if (statement === 'COMMIT') {
      transactionEvents.push('commit')
      return { rowCount: 0, rows: [] }
    }
    if (statement === 'ROLLBACK') {
      transactionEvents.push('rollback')
      return { rowCount: 0, rows: [] }
    }
    if (statement.includes('set_config')) {
      transactionEvents.push('headers')
      return { rowCount: 1, rows: [{ set_config: '' }] }
    }
    if (statement.includes('INSERT INTO public.channels')) {
      transactionEvents.push('insert')
      const row = existingChannelId === null
        ? { id: '77', version: null, rollout_version: null, public: false, paused_at: null, inserted: true }
        : { id: String(existingChannelId), version: 5, rollout_version: null, public: false, paused_at: null, inserted: false }
      return { rowCount: 1, rows: [{ row }] }
    }
    if (statement.includes('FROM public.app_versions')) {
      transactionEvents.push('version')
      return versionId === null
        ? { rowCount: 0, rows: [] }
        : { rowCount: 1, rows: [{ id: BigInt(versionId) }] }
    }
    throw new Error(`Unexpected transaction statement: ${statement}`)
  })
}

describe('public channel post', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    transactionEvents.splice(0)
    checkPermission.mockResolvedValue(true)
    checkPermissionPg.mockImplementation(async (_context: unknown, permission: string) => {
      transactionEvents.push(`permission:${permission}`)
      return true
    })
    assertCanPromoteChannelInTransaction.mockImplementation(async () => {
      transactionEvents.push('promote')
    })
    setChannelInTransaction.mockImplementation(async () => {
      transactionEvents.push('set')
      return { channelName: 'preview', versionName: '1.0.0' }
    })
    isValidAppId.mockReturnValue(true)
    adminQuery.mockImplementation(buildAdminChain())
    updateOrCreateChannel.mockResolvedValue({ data: { id: 99 }, error: null })
    getPgClient.mockReturnValue(pgClient)
    pgClient.connect.mockResolvedValue(dbClient)
    getPgExecutor.mockReturnValue(pgSession)
    closeClient.mockResolvedValue(undefined)
    configureTransaction()
  })

  it('does not update the existing channel returned by the insert without update permission', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    updateOrCreateChannel.mockRejectedValueOnce(new ChannelAlreadyExistsError({ id: 42, version: null, rollout_version: null, public: false, paused_at: null }))
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'channel.update_settings')
    await expect(post(context(), { app_id: 'com.test.channel-stale', channel: 'pr-1' }, apiKey())).rejects.toThrow('You can\'t access this app')
    expect(updateOrCreateChannel).toHaveBeenCalledOnce()
  })

  it('requires app settings permission to create a public channel', async () => {
    checkPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.preview',
      channel: 'preview-default',
      public: true,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_access_app' }),
    })

    expect(checkPermission).toHaveBeenNthCalledWith(1, c, 'app.create_channel', { appId: 'com.test.preview' })
    expect(checkPermission).toHaveBeenNthCalledWith(2, c, 'app.update_settings', { appId: 'com.test.preview' })
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('requires app settings permission to make an existing private channel public', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: false,
    }))
    checkPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.preview',
      channel: 'preview-existing',
      public: true,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_access_app' }),
    })

    expect(checkPermission).toHaveBeenNthCalledWith(1, c, 'channel.update_settings', { appId: 'com.test.preview', channelId: 42 })
    expect(checkPermission).toHaveBeenNthCalledWith(2, c, 'app.update_settings', { appId: 'com.test.preview' })
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('maps the metadata alias onto the version_number strategy', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: true,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.disable-auto-update',
      channel: 'production',
      disableAutoUpdate: 'metadata' as any,
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(
      c,
      expect.objectContaining({ disable_auto_update: 'version_number' }),
      42,
      true,
    )
  })

  it('rejects an unknown disable auto update strategy with a readable error', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: true,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.disable-auto-update',
      channel: 'production',
      disableAutoUpdate: 'meta' as any,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'invalid_disable_auto_update' }),
    })

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })
  it('requires promote permission before explicit version lookup, even when the name is current', async () => {
    const fromCalls: string[] = []
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      fromCalls,
    }))
    checkPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.same-version',
      channel: 'production',
      version: '1.0.0',
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_access_app' }),
    })

    expect(checkPermission).toHaveBeenNthCalledWith(1, expect.anything(), 'channel.update_settings', { appId: 'com.test.same-version', channelId: 42 })
    expect(checkPermission).toHaveBeenNthCalledWith(2, expect.anything(), 'channel.promote_bundle', { appId: 'com.test.same-version', channelId: 42 })
    expect(fromCalls).toEqual(['channels', 'apps'])
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('creates and promotes a new channel in one transaction after its scoped grant exists', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()
    const key = apiKey()

    await post(c, {
      app_id: 'com.test.new-channel-version',
      channel: 'preview',
      version: '1.0.0',
    }, key)

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
    expect(assertCanPromoteChannelInTransaction).toHaveBeenCalledWith(c, expect.objectContaining({
      app_id: 'com.test.new-channel-version',
      channel_id: 77,
    }), key, dbClient)
    expect(setChannelInTransaction).toHaveBeenCalledWith(c, {
      app_id: 'com.test.new-channel-version',
      channel_id: 77,
      version_id: 123,
    }, key, dbClient)
    expect(transactionEvents).toEqual([
      'begin',
      'headers',
      'permission:app.create_channel',
      'insert',
      'promote',
      'version',
      'set',
      'commit',
    ])
    expect(c.json).toHaveBeenCalledWith({ status: 'ok', id: 77, public: false })
  })

  it('rolls back the new channel when its post-insert scoped promotion permission is denied', async () => {
    const denied = new HTTPException(400, { message: 'You can\'t access this app' })
    assertCanPromoteChannelInTransaction.mockImplementation(async () => {
      transactionEvents.push('promote')
      throw denied
    })
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.new-channel-permission-denied',
      channel: 'preview',
      version: '1.0.0',
    }, apiKey())).rejects.toBe(denied)

    expect(transactionEvents).toEqual([
      'begin',
      'headers',
      'permission:app.create_channel',
      'insert',
      'promote',
      'rollback',
    ])
    expect(setChannelInTransaction).not.toHaveBeenCalled()
  })

  it('requires promote bundle permission to explicitly clear a channel version', async () => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42, existingChannelVersion: 123 }))
    checkPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.clear-version',
      channel: 'production',
      version: null,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_access_app' }),
    })

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('rejects rollout target changes without channel promote permission', async () => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42, existingChannelVersion: 123 }))
    checkPermission
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.rollout-auth',
      channel: 'production',
      rolloutVersion: '2.0.0',
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_promote_bundle' }),
    })

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('returns cannot_find_version when the requested version does not exist on an existing channel', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionId: null,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.missing-version',
      channel: 'production',
      version: '9.9.9',
    }, apiKey())).rejects.toMatchObject({
      message: 'Cannot find version',
      cause: expect.objectContaining({ error: 'cannot_find_version' }),
    })

    expect(logPgError).not.toHaveBeenCalled()
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('rejects create_only with 409 channel_exists when the channel already exists without mutating it', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 7,
      existingChannelPublic: true,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.create-only-exists',
      channel: 'production',
      version: null,
      create_only: true,
    }, apiKey())).rejects.toMatchObject({
      status: 409,
      message: 'Channel already exists',
      cause: expect.objectContaining({ error: 'channel_exists', exists: true, channel: 'production' }),
    })

    expect(checkPermission).toHaveBeenCalledWith(c, 'app.create_channel', { appId: 'com.test.create-only-exists' })
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('denies create_only before revealing an existing channel when app.create_channel is missing', async () => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42 }))
    checkPermission.mockResolvedValue(false)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.create-only-no-perm',
      channel: 'secret-channel',
      create_only: true,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_access_app' }),
    })

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })
})
