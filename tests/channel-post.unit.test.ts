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

  it('rechecks update permission after a concurrent channel creation', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const conflict = Object.assign(new Error('duplicate channel'), { code: '23505', constraint: 'unique_name_app_id' })
    updateOrCreateChannel.mockRejectedValueOnce(conflict)
    const initialLookup = buildAdminChain()
    const existingLookup = buildAdminChain({ existingChannelId: 42 })
    let channelLookups = 0
    adminQuery.mockImplementation((text: string, values: unknown[]) => {
      if (text.includes('FROM public.channels'))
        channelLookups++
      return channelLookups > 1 ? existingLookup(text, values) : initialLookup(text, values)
    })
    const c = context()
    await post(c, { app_id: 'com.test.channel-race', channel: 'preview' }, apiKey())
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.channel-race', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenLastCalledWith(c, expect.anything(), 42, true)
  })

  it('updates the existing channel returned by the insert when the lookup was stale', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    // Hyperdrive served a cached "no channel"; the insert found the real row instead of failing.
    const existing = { id: 42, version: 5, rollout_version: null, public: false, paused_at: null }
    updateOrCreateChannel.mockRejectedValueOnce(new ChannelAlreadyExistsError(existing))
    let channelLookups = 0
    const lookup = buildAdminChain()
    adminQuery.mockImplementation((text: string, values: unknown[]) => {
      if (text.includes('FROM public.channels'))
        channelLookups++
      return lookup(text, values)
    })
    const c = context()
    await post(c, { app_id: 'com.test.channel-stale', channel: 'pr-1', disableAutoUpdate: 'none' }, apiKey())
    expect(channelLookups).toBe(1)
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.channel-stale', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledTimes(2)
    expect(updateOrCreateChannel).toHaveBeenLastCalledWith(c, expect.objectContaining({ version: 5, disable_auto_update: 'none' }), 42, true)
  })

  it('updates the existing channel returned by the insert when the conflict retry lookup was stale', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const conflict = Object.assign(new Error('duplicate channel'), { code: '23505', constraint: 'unique_name_app_id' })
    const existing = { id: 42, version: 5, rollout_version: null, public: false, paused_at: null }
    updateOrCreateChannel.mockRejectedValueOnce(conflict).mockRejectedValueOnce(new ChannelAlreadyExistsError(existing))
    let channelLookups = 0
    const lookup = buildAdminChain()
    adminQuery.mockImplementation((text: string, values: unknown[]) => {
      if (text.includes('FROM public.channels'))
        channelLookups++
      return lookup(text, values)
    })
    const c = context()
    await post(c, { app_id: 'com.test.channel-race', channel: 'preview', disableAutoUpdate: 'none' }, apiKey())
    expect(channelLookups).toBe(2)
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.channel-race', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledTimes(3)
    expect(updateOrCreateChannel).toHaveBeenLastCalledWith(c, expect.objectContaining({ version: 5, disable_auto_update: 'none' }), 42, true)
  })

  it('does not update the existing channel returned by the insert without update permission', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    updateOrCreateChannel.mockRejectedValueOnce(new ChannelAlreadyExistsError({ id: 42, version: null, rollout_version: null, public: false, paused_at: null }))
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'channel.update_settings')
    await expect(post(context(), { app_id: 'com.test.channel-stale', channel: 'pr-1' }, apiKey())).rejects.toThrow('You can\'t access this app')
    expect(updateOrCreateChannel).toHaveBeenCalledOnce()
  })

  it('rolls back create-and-promote and updates the existing channel returned by the insert', async () => {
    configureTransaction(123, 42)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()
    await post(c, { app_id: 'com.test.channel-stale', channel: 'pr-1', version: '1.0.0' }, apiKey())
    expect(transactionEvents).toContain('rollback')
    expect(transactionEvents).not.toContain('commit')
    expect(setChannelInTransaction).not.toHaveBeenCalled()
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.channel-stale', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ version: 123 }), 42, false)
  })

  it('rejects the concurrent update when the key has only creation permission', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    updateOrCreateChannel.mockRejectedValueOnce(Object.assign(new Error('duplicate channel'), { code: '23505', constraint: 'unique_name_app_id' }))
    const initialLookup = buildAdminChain()
    const existingLookup = buildAdminChain({ existingChannelId: 42 })
    let channelLookups = 0
    adminQuery.mockImplementation((text: string, values: unknown[]) => {
      if (text.includes('FROM public.channels'))
        channelLookups++
      return channelLookups > 1 ? existingLookup(text, values) : initialLookup(text, values)
    })
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'channel.update_settings')
    await expect(post(context(), { app_id: 'com.test.channel-race', channel: 'preview' }, apiKey())).rejects.toThrow('You can\'t access this app')
    expect(updateOrCreateChannel).toHaveBeenCalledOnce()
  })

  it('does not insert when the channel lookup fails', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const failure = new Error('lookup unavailable')
    adminQuery.mockRejectedValueOnce(failure)
    await expect(post(context(), { app_id: 'com.test.channel-lookup', channel: 'preview' }, apiKey())).rejects.toBe(failure)
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('retries a channel conflict only once', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const conflict = Object.assign(new Error('duplicate channel'), { code: '23505', constraint: 'unique_name_app_id' })
    updateOrCreateChannel.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict)
    await expect(post(context(), { app_id: 'com.test.channel-race', channel: 'preview' }, apiKey())).rejects.toBe(conflict)
    expect(updateOrCreateChannel).toHaveBeenCalledTimes(2)
  })

  it('names app.update_settings when a key that can only create channels asks for a public one', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    // Write/Developer keys hold app.create_channel but not app.update_settings.
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'app.update_settings')

    const denied = await post(context(), { app_id: 'com.test.default-denied', channel: 'prod', public: true }, apiKey()).catch((error: Error) => error)

    expect(denied).toBeInstanceOf(Error)
    expect((denied as Error).message).toContain('app.update_settings')
    expect((denied as Error & { cause?: unknown }).cause).toMatchObject({
      error: 'cannot_access_app',
      app_id: 'com.test.default-denied',
      required_permission: 'app.update_settings',
    })
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'app.create_channel', { appId: 'com.test.default-denied' })
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('defaults legacy public mobile channel writes to electron false', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.legacy-mobile',
      channel: 'ios-default',
      public: true,
      ios: true,
      android: false,
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(
      c,
      expect.objectContaining({
        app_id: 'com.test.legacy-mobile',
        name: 'ios-default',
        public: true,
        ios: true,
        android: false,
        electron: false,
      }),
      null,
      true,
    )
    expect(c.json).toHaveBeenCalledWith({ status: 'ok' })
  })

  it('preserves explicit electron platform selection', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.explicit-electron',
      channel: 'all-platforms',
      public: true,
      ios: true,
      android: true,
      electron: true,
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ electron: true }), null, true)
  })

  it('keeps legacy all-platform public writes electron-compatible when both mobile flags are true', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.legacy-all-platforms',
      channel: 'production',
      public: true,
      ios: true,
      android: true,
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.not.objectContaining({ electron: false }), null, true)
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

  it('allows channel settings updates that retain an already-public channel', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: true,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.already-public',
      channel: 'production',
      public: true,
      allow_emulator: true,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledTimes(1)
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.already-public', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(
      c,
      expect.objectContaining({ version: 123, public: true, allow_emulator: true }),
      42,
      true,
    )
  })

  it('maps updatePackage onto the channel row', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: true,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.update-package',
      channel: 'production',
      updatePackage: 'zip_from_builtin',
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(
      c,
      expect.objectContaining({ update_package: 'zip_from_builtin' }),
      42,
      true,
    )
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

  it('maps zip package mismatches from the database', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingChannelPublic: true,
    }))
    updateOrCreateChannel.mockRejectedValue(new Error('CHANNEL_ZIP_REQUIRED: Channel "production" requires a zip package, but bundle "1.2.3" has no zip. Upload a full zip (omit --delta-only) or set the channel to delta only / zip and delta.'))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.update-package',
      channel: 'production',
      updatePackage: 'zip',
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'channel_zip_required' }),
    })
  })

  it('preserves the stable version for a settings-only update without channel.read or bundle lookup', async () => {
    const fromCalls: string[] = []
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      fromCalls,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.settings-only',
      channel: 'production',
      public: false,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledTimes(1)
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.settings-only', channelId: 42 })
    expect(fromCalls).toEqual(['channels', 'apps'])
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ version: 123, public: false }), 42, true)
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

  it('uses the admin version lookup after a scoped channel key proves settings and promote permissions', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionId: 456,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.channel-admin-version',
      channel: 'production',
      version: '2.0.0',
    }, apiKey())

    expect(checkPermission).toHaveBeenNthCalledWith(1, c, 'channel.update_settings', { appId: 'com.test.channel-admin-version', channelId: 42 })
    expect(checkPermission).toHaveBeenNthCalledWith(2, c, 'channel.promote_bundle', { appId: 'com.test.channel-admin-version', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ version: 456 }), 42, false)
  })

  it('writes a rollout promotion as the stable version when body.version is omitted', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: 456,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.promote-rollout',
      channel: 'production',
      promoteToStable: true,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.promote_bundle', { appId: 'com.test.promote-rollout', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ version: 456, rollout_version: null }), 42, false)
  })

  it('keeps promoteToStable plus rolloutVersion as promote-and-clear', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: 456,
      versionId: 789,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.promote-with-target',
      channel: 'production',
      promoteToStable: true,
      rolloutVersion: '1.5.16',
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      version: 789,
      rollout_version: null,
      rollout_enabled: false,
      rollout_percentage_bps: 0,
    }), 42, false)
  })

  it('promotes the leftover rollout to stable and assigns a new rollout target in one write', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: 456,
      versionId: 789,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.advance-rollout',
      channel: 'production',
      advanceRollout: true,
      rolloutVersion: '1.5.16',
      rolloutPercentageBps: 1000,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.promote_bundle', { appId: 'com.test.advance-rollout', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      version: 456,
      rollout_version: 789,
      rollout_enabled: true,
      rollout_percentage_bps: 1000,
    }), 42, false)
  })

  it('unlinks the rollout bundle when progressive rollout is disabled', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: 456,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.disable-rollout',
      channel: 'production',
      rolloutEnabled: false,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.disable-rollout', channelId: 42 })
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.promote_bundle', { appId: 'com.test.disable-rollout', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      rollout_enabled: false,
      rollout_version: null,
      rollout_paused_at: null,
      rollout_pause_reason: null,
    }), 42, true)
  })

  it('forces unlink on disable even when rolloutVersion is also sent', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: 456,
      versionId: 789,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.disable-with-version',
      channel: 'production',
      rolloutEnabled: false,
      rolloutVersion: '2.0.0',
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      rollout_enabled: false,
      rollout_version: null,
    }), 42, true)
  })

  it('requires promote permission to disable rollout even with no linked rollout bundle', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      existingRolloutVersion: null,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.disable-no-rollout',
      channel: 'production',
      rolloutEnabled: false,
    }, apiKey())

    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.update_settings', { appId: 'com.test.disable-no-rollout', channelId: 42 })
    expect(checkPermission).toHaveBeenCalledWith(c, 'channel.promote_bundle', { appId: 'com.test.disable-no-rollout', channelId: 42 })
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      rollout_enabled: false,
      rollout_version: null,
    }), 42, true)
  })

  it.each([
    { rolloutPercentage: 0 },
    { rollout_percentage: 25 },
    { rolloutPercentageBps: 0 },
    { rollout_percentage_bps: 2500 },
    { rolloutEnabled: true },
    { rolloutEnabled: false },
    { rollout_enabled: true },
    { rollout_enabled: false },
  ])('rejects %j on an existing channel without promote permission', async (rollout) => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42, existingChannelVersion: 123 }))
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'channel.promote_bundle')
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.rollout-delivery-auth',
      channel: 'production',
      ...rollout,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_promote_bundle' }),
    })

    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('rejects rollout share changes without promote permission when the insert finds an existing channel', async () => {
    updateOrCreateChannel.mockRejectedValueOnce(new ChannelAlreadyExistsError({ id: 42, version: 123, rollout_version: null, public: false, paused_at: null }))
    checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission !== 'channel.promote_bundle')
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.rollout-delivery-stale',
      channel: 'production',
      rolloutPercentage: 25,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'cannot_promote_bundle' }),
    })

    expect(updateOrCreateChannel).toHaveBeenCalledOnce()
  })

  it('does not require promote permission for other rollout settings or null rollout delivery fields', async () => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42, existingChannelVersion: 123 }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.rollout-settings-only',
      channel: 'production',
      rolloutCacheTtlSeconds: 120,
      rolloutPercentage: null as unknown as number,
      rolloutEnabled: null as unknown as boolean,
    }, apiKey())

    expect(checkPermission).not.toHaveBeenCalledWith(c, 'channel.promote_bundle', expect.anything())
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.not.objectContaining({ rollout_percentage_bps: expect.anything() }), 42, true)
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.not.objectContaining({ rollout_enabled: expect.anything() }), 42, true)
  })

  it('creates a channel with rollout fields without a channel promote check', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.rollout-create',
      channel: 'staging',
      rolloutEnabled: true,
      rolloutPercentage: 25,
    }, apiKey())

    expect(checkPermission).not.toHaveBeenCalledWith(c, 'channel.promote_bundle', expect.anything())
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({
      rollout_enabled: true,
      rollout_percentage_bps: 2500,
    }), null, true)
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

  it('rolls back the new channel when the requested bundle is missing', async () => {
    configureTransaction(null)
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.new-channel-version-missing',
      channel: 'preview',
      version: '1.0.0',
    }, apiKey())).rejects.toThrow()

    expect(transactionEvents).toEqual([
      'begin',
      'headers',
      'permission:app.create_channel',
      'insert',
      'promote',
      'version',
      'rollback',
    ])
    expect(setChannelInTransaction).not.toHaveBeenCalled()
  })

  it('rolls back the new channel when bundle association fails', async () => {
    const associationError = new HTTPException(400, { message: 'Cannot associate bundle with the new channel' })
    setChannelInTransaction.mockImplementation(async () => {
      transactionEvents.push('set')
      throw associationError
    })
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.new-channel-association-failure',
      channel: 'preview',
      version: '1.0.0',
    }, apiKey())).rejects.toBe(associationError)

    expect(transactionEvents).toEqual([
      'begin',
      'headers',
      'permission:app.create_channel',
      'insert',
      'promote',
      'version',
      'set',
      'rollback',
    ])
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

  it('filters numeric rollout target ids to active bundles', async () => {
    const versionQueries: Array<[string, readonly unknown[]]> = []
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionId: 456,
      versionQueries,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await post(context(), {
      app_id: 'com.test.rollout-id',
      channel: 'production',
      rolloutVersion: 456,
    }, apiKey())

    const rolloutIdQuery = versionQueries.find(([, values]) => values.includes(456))
    expect(rolloutIdQuery).toBeDefined()
    expect(rolloutIdQuery![0]).toContain('id = $2')
    expect(rolloutIdQuery![0]).toContain('deleted = false')
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'channel.promote_bundle', { appId: 'com.test.rollout-id', channelId: 42 })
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

  it('rejects rollout targets when a channel has no stable bundle', async () => {
    adminQuery.mockImplementation(buildAdminChain({ existingChannelId: 42, existingChannelVersion: null }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.rollout-no-stable',
      channel: 'new-rollout-channel',
      rolloutVersion: '2.0.0',
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'missing_stable_version' }),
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

  it('returns cannot_find_version when a rolloutVersion name or numeric id does not exist', async () => {
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionId: null,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.missing-rollout-name',
      channel: 'production',
      rolloutVersion: '9.9.9',
    }, apiKey())).rejects.toMatchObject({
      message: 'Cannot find version',
      cause: expect.objectContaining({ error: 'cannot_find_version' }),
    })

    await expect(post(context(), {
      app_id: 'com.test.missing-rollout-id',
      channel: 'production',
      rolloutVersion: 999999,
    }, apiKey())).rejects.toMatchObject({
      message: 'Cannot find version',
      cause: expect.objectContaining({ error: 'cannot_find_version' }),
    })

    expect(logPgError).not.toHaveBeenCalled()
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('returns cannot_find_version without querying Postgres for invalid version inputs', async () => {
    const versionQueries: Array<[string, readonly unknown[]]> = []
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionQueries,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    await expect(post(context(), {
      app_id: 'com.test.invalid-rollout-id',
      channel: 'production',
      rolloutVersion: 1.5,
    }, apiKey())).rejects.toMatchObject({
      message: 'Cannot find version',
      cause: expect.objectContaining({ error: 'cannot_find_version' }),
    })

    await expect(post(context(), {
      app_id: 'com.test.invalid-version-type',
      channel: 'production',
      version: 123 as unknown as string,
    }, apiKey())).rejects.toMatchObject({
      message: 'Cannot find version',
      cause: expect.objectContaining({ error: 'cannot_find_version' }),
    })

    expect(versionQueries).toHaveLength(0)
    expect(logPgError).not.toHaveBeenCalled()
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('preserves database errors from version lookup instead of turning them into cannot_find_version', async () => {
    const dbFailure = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    adminQuery.mockImplementation(buildAdminChain({
      existingChannelId: 42,
      existingChannelVersion: 123,
      versionError: dbFailure,
    }))
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.version-db-failure',
      channel: 'production',
      version: '2.0.0',
    }, apiKey())).rejects.toBe(dbFailure)

    expect(logPgError).toHaveBeenCalledWith(c, 'channel_post_find_version', dbFailure)
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('rejects missing, empty, or whitespace-only channel names before touching Postgres', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    for (const channel of [undefined, null, '', '   ']) {
      await expect(post(context(), {
        app_id: 'com.test.missing-channel',
        channel: channel as unknown as string,
      }, apiKey())).rejects.toMatchObject({
        message: 'You must provide a channel name',
        cause: expect.objectContaining({ error: 'missing_channel_name' }),
      })
    }

    expect(getPgClient).not.toHaveBeenCalled()
    expect(checkPermission).not.toHaveBeenCalled()
    expect(updateOrCreateChannel).not.toHaveBeenCalled()
  })

  it('rejects non-string or NUL-containing channel names, non-string app_id, and non-object bodies before touching Postgres', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')

    for (const channel of [123, true, {}, ['production'], 'production\0']) {
      await expect(post(context(), {
        app_id: 'com.test.invalid-channel',
        channel: channel as unknown as string,
      }, apiKey())).rejects.toMatchObject({
        message: 'Invalid channel',
        cause: expect.objectContaining({ error: 'invalid_channel' }),
      })
    }

    await expect(post(context(), {
      app_id: ['com.test.array-app-id'] as unknown as string,
      channel: 'production',
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'invalid_app_id' }),
    })

    for (const invalidBody of [null, [], 'production']) {
      await expect(post(context(), invalidBody as never, apiKey())).rejects.toMatchObject({
        message: 'Invalid JSON body',
        cause: expect.objectContaining({ error: 'invalid_json_parse_body' }),
      })
    }

    expect(getPgClient).not.toHaveBeenCalled()
    expect(checkPermission).not.toHaveBeenCalled()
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

  it('rejects create_only with 409 channel_exists on concurrent insert race without retrying as an update', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const existing = { id: 42, version: 9, rollout_version: null, public: true, paused_at: null }
    updateOrCreateChannel.mockRejectedValueOnce(new ChannelAlreadyExistsError(existing))
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.create-only-race',
      channel: 'production',
      version: null,
      create_only: true,
    }, apiKey())).rejects.toMatchObject({
      status: 409,
      message: 'Channel already exists',
      cause: expect.objectContaining({ error: 'channel_exists', exists: true, channel: 'production' }),
    })

    expect(updateOrCreateChannel).toHaveBeenCalledTimes(1)
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.anything(), null, false)
    expect(checkPermission).not.toHaveBeenCalledWith(c, 'channel.update_settings', expect.anything())
  })

  it('rejects create_only with 409 channel_exists on Postgres 23505 unique conflict without retrying as an update', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const conflict = Object.assign(new Error('duplicate channel'), { code: '23505', constraint: 'unique_name_app_id' })
    updateOrCreateChannel.mockRejectedValueOnce(conflict)
    const c = context()

    await expect(post(c, {
      app_id: 'com.test.create-only-pg-conflict',
      channel: 'production',
      version: null,
      createOnly: true,
    }, apiKey())).rejects.toMatchObject({
      status: 409,
      message: 'Channel already exists',
      cause: expect.objectContaining({ error: 'channel_exists', exists: true }),
    })

    expect(updateOrCreateChannel).toHaveBeenCalledTimes(1)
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

  it('creates a missing channel normally when create_only is true and rejects non-boolean values', async () => {
    const { post } = await import('../backend/functions/_backend/public/channel/post.ts')
    const c = context()

    await post(c, {
      app_id: 'com.test.create-only-new',
      channel: 'staging',
      version: null,
      create_only: true,
    }, apiKey())

    expect(updateOrCreateChannel).toHaveBeenCalledTimes(1)
    expect(updateOrCreateChannel).toHaveBeenCalledWith(c, expect.objectContaining({ name: 'staging', version: null }), null, false)

    await expect(post(context(), {
      app_id: 'com.test.create-only-invalid',
      channel: 'staging',
      create_only: 'yes' as unknown as boolean,
    }, apiKey())).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'invalid_create_only' }),
    })
  })
})
