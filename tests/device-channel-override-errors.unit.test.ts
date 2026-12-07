import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  backgroundTaskMock,
  capturePosthogExceptionMock,
  checkPermissionMock,
  cloudlogErrMock,
  cloudlogMock,
  sendDiscordAlert500Mock,
  syncLegacyChannelSelfOverrideDeleteForDeviceMock,
  syncLegacyChannelSelfOverrideForDeviceMock,
  updateOrCreateChannelDeviceMock,
  withRlsContextMock,
} = vi.hoisted(() => ({
  backgroundTaskMock: vi.fn(),
  capturePosthogExceptionMock: vi.fn(),
  checkPermissionMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  sendDiscordAlert500Mock: vi.fn(),
  syncLegacyChannelSelfOverrideDeleteForDeviceMock: vi.fn(),
  syncLegacyChannelSelfOverrideForDeviceMock: vi.fn(),
  updateOrCreateChannelDeviceMock: vi.fn(),
  withRlsContextMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/channelSelfStore.ts', () => ({
  syncLegacyChannelSelfOverrideDeleteForDevice: syncLegacyChannelSelfOverrideDeleteForDeviceMock,
  syncLegacyChannelSelfOverrideForDevice: syncLegacyChannelSelfOverrideForDeviceMock,
}))

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({
  capturePosthogException: capturePosthogExceptionMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
  serializeError: (error: unknown) => ({
    cause: error instanceof Error ? error.cause : undefined,
    message: error instanceof Error ? error.message : String(error),
    name: error instanceof Error ? error.name : 'Error',
    stack: error instanceof Error ? error.stack ?? 'N/A' : 'N/A',
  }),
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: checkPermissionMock,
}))

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  updateOrCreateChannelDevice: updateOrCreateChannelDeviceMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>()
  return {
    ...actual,
    withRlsContext: withRlsContextMock,
  }
})

vi.mock('../supabase/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: backgroundTaskMock,
  }
})

function createContext(url = 'https://api.capgo.app/device') {
  const request = new Request(url, {
    body: JSON.stringify({ app_id: 'com.example.app', channel: 'beta', device_id: '11111111-1111-4111-8111-111111111111' }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  return {
    get: vi.fn((key: string) => {
      if (key === 'auth') {
        return {
          apikey: null,
          authType: 'jwt',
          jwt: 'Bearer jwt-test',
          userId: 'user-test',
        }
      }
      if (key === 'requestId')
        return 'request-test'
      return undefined
    }),
    header: vi.fn(),
    json: vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
      status,
    })),
    req: {
      header: () => undefined,
      method: 'POST',
      raw: request,
      url,
    },
  } as any
}

function mockChannelLookup(channel = { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false }) {
  withRlsContextMock.mockImplementation(async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) => run({
    query: vi.fn(async (sql: string) => (
      sql.includes('FROM public.channels')
        ? { rows: [{ row: channel }] }
        : { rowCount: 0, rows: [] }
    )),
  }))
}

describe('device channel override error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backgroundTaskMock.mockImplementation((_c: unknown, promise: Promise<unknown>) => promise)
    capturePosthogExceptionMock.mockResolvedValue(true)
    sendDiscordAlert500Mock.mockResolvedValue(true)
    checkPermissionMock.mockResolvedValue(true)
    syncLegacyChannelSelfOverrideForDeviceMock.mockResolvedValue(true)
    syncLegacyChannelSelfOverrideDeleteForDeviceMock.mockResolvedValue(true)
    updateOrCreateChannelDeviceMock.mockResolvedValue({ error: null })
    mockChannelLookup()
  })

  it.each([
    ['non-string device_id', 12345 as unknown as string],
    ['whitespace-only device_id', '   '],
    ['device_id containing NUL byte', 'device\u0000id'],
  ])('rejects %s with 400 invalid_device_id', async (_label, deviceId) => {
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta', device_id: deviceId }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_device_id' })
    expect(updateOrCreateChannelDeviceMock).not.toHaveBeenCalled()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('rejects channel names containing NUL bytes with 400 invalid_channel', async () => {
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta\u0000', device_id: '11111111-1111-4111-8111-111111111111' }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_channel' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('maps concurrent channel/app deletion (23503) in POST /device to 404 channel_not_found', async () => {
    updateOrCreateChannelDeviceMock.mockResolvedValue({
      error: Object.assign(new Error('violates foreign key constraint'), { code: '23503' }),
    })
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta', device_id: '11111111-1111-4111-8111-111111111111' }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'channel_not_found' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('returns 503 upstream_unavailable without 500 alerts when POST /device hits a transient DB error', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    updateOrCreateChannelDeviceMock.mockResolvedValue({ error: transientError })
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta', device_id: '11111111-1111-4111-8111-111111111111' }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'upstream_unavailable',
      message: 'Database temporarily unavailable',
      moreInfo: {},
    })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('returns 503 upstream_unavailable when channel lookup in POST /device hits a transient DB error', async () => {
    const transientError = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    withRlsContextMock.mockRejectedValueOnce(transientError)
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta', device_id: '11111111-1111-4111-8111-111111111111' }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'upstream_unavailable' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('does not leak internal DB error objects in moreInfo for non-transient POST /device 500s', async () => {
    const internalError = Object.assign(new Error('unexpected constraint failure'), {
      code: '23514',
      constraint: 'internal_secret_constraint',
      detail: 'internal detail',
    })
    updateOrCreateChannelDeviceMock.mockResolvedValue({ error: internalError })
    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(c, { app_id: 'com.example.app', channel: 'beta', device_id: '11111111-1111-4111-8111-111111111111' }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'channel_device_error',
      message: 'Error setting channel override',
      moreInfo: {},
    })
    expect(sendDiscordAlert500Mock).toHaveBeenCalledOnce()
  })

  it('propagates transient DB errors as 503 and maps 23503 to 404 in private channel_device writes', async () => {
    const { setChannelDeviceOverride } = await import('../supabase/functions/_backend/private/channel_device.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')

    // Case 1: transient DB error during upsert -> 503, no 500 alert
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    withRlsContextMock
      .mockImplementationOnce(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
        query: vi.fn(async () => ({ rows: [{ row: { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false } }] })),
      }))
      .mockRejectedValueOnce(transientError)

    const c1 = createContext('https://api.capgo.app/private/channel_device')
    let thrown1: unknown
    try {
      await setChannelDeviceOverride(c1, { app_id: 'com.example.app', channel_id: 42, device_id: '11111111-1111-4111-8111-111111111111' })
    }
    catch (error) {
      thrown1 = error
    }
    const res1 = await onError('api')(thrown1, c1)
    expect(res1.status).toBe(503)
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()

    // Case 2: concurrent channel deletion (23503) -> 404 channel_not_found
    const fkError = Object.assign(new Error('violates foreign key constraint'), { code: '23503' })
    withRlsContextMock
      .mockImplementationOnce(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
        query: vi.fn(async () => ({ rows: [{ row: { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false } }] })),
      }))
      .mockRejectedValueOnce(fkError)

    const c2 = createContext('https://api.capgo.app/private/channel_device')
    let thrown2: unknown
    try {
      await setChannelDeviceOverride(c2, { app_id: 'com.example.app', channel_id: 42, device_id: '11111111-1111-4111-8111-111111111111' })
    }
    catch (error) {
      thrown2 = error
    }
    const res2 = await onError('api')(thrown2, c2)
    expect(res2.status).toBe(404)
    expect(await res2.json()).toMatchObject({ error: 'channel_not_found' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('normalizes uppercase and padded device_id in POST /device and reconciles legacy rows including tab-padded IDs', async () => {
    const queryMock = vi.fn(async (sql: string) => (
      sql.includes('FROM public.channels')
        ? { rows: [{ row: { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false } }] }
        : { rowCount: 1, rows: [] }
    ))
    withRlsContextMock.mockImplementation(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
      query: queryMock,
    }))

    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const c = createContext()
    const rawDeviceId = '\tA1B2C3D4-1111-4111-8111-ABCDEF123456\t'
    const normalized = 'a1b2c3d4-1111-4111-8111-abcdef123456'

    const response = await post(
      c,
      { app_id: 'com.example.app', channel: 'beta', device_id: rawDeviceId },
      { key: 'capg-key' } as any,
    )

    expect(response.status).toBe(200)
    expect(updateOrCreateChannelDeviceMock).toHaveBeenCalledWith(
      c,
      expect.objectContaining({
        app_id: 'com.example.app',
        channel_id: 42,
        device_id: normalized,
        is_self_set: false,
      }),
    )
    expect(queryMock).toHaveBeenCalledWith(
      `DELETE FROM public.channel_devices WHERE app_id = $1 AND device_id <> $2 AND (device_id = $3 OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = $2)`,
      ['com.example.app', normalized, rawDeviceId],
    )
    expect(queryMock).toHaveBeenCalledWith(
      `SELECT 1 FROM public.channel_devices WHERE app_id = $1 AND device_id <> $2 AND (device_id = $3 OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = $2) LIMIT 1`,
      ['com.example.app', normalized, rawDeviceId],
    )
    expect(syncLegacyChannelSelfOverrideForDeviceMock).toHaveBeenCalledWith(
      c,
      expect.anything(),
      expect.objectContaining({
        app_id: 'com.example.app',
        channel_id: 42,
        device_id: normalized,
      }),
    )
  })

  it('rejects POST /device before writing when a legacy row exists in another channel the caller cannot manage', async () => {
    const queryMock = vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channels'))
        return { rows: [{ row: { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false } }] }
      if (sql.includes('SELECT DISTINCT channel_id'))
        return { rows: [{ row: { channel_id: 99 } }] }
      return { rowCount: 0, rows: [] }
    })
    withRlsContextMock.mockImplementation(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
      query: queryMock,
    }))
    checkPermissionMock.mockImplementation(async (_c: unknown, _perm: string, scope?: { channelId?: number }) => scope?.channelId === 42)

    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(
        c,
        { app_id: 'com.example.app', channel: 'beta', device_id: 'A1B2C3D4-1111-4111-8111-ABCDEF123456' },
        { key: 'capg-key' } as any,
      )
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: 'cannot_access_channel' })
    expect(updateOrCreateChannelDeviceMock).not.toHaveBeenCalled()
    expect(syncLegacyChannelSelfOverrideForDeviceMock).not.toHaveBeenCalled()
  })

  it('fails POST /device with 403 when a legacy row still remains after RLS-scoped DELETE', async () => {
    const queryMock = vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channels'))
        return { rows: [{ row: { id: 42, app_id: 'com.example.app', owner_org: '22222222-2222-4222-8222-222222222222', public: false } }] }
      if (sql.includes('SELECT 1 FROM public.channel_devices'))
        return { rows: [{ '?column?': 1 }] }
      return { rowCount: 0, rows: [] }
    })
    withRlsContextMock.mockImplementation(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
      query: queryMock,
    }))

    const { post } = await import('../supabase/functions/_backend/public/device/post.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await post(
        c,
        { app_id: 'com.example.app', channel: 'beta', device_id: 'A1B2C3D4-1111-4111-8111-ABCDEF123456' },
        { key: 'capg-key' } as any,
      )
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: 'cannot_access_channel' })
    expect(syncLegacyChannelSelfOverrideForDeviceMock).not.toHaveBeenCalled()
  })

  it('normalizes uppercase and padded device_id in DELETE /device and removes legacy variants', async () => {
    const queryMock = vi.fn(async () => ({ rowCount: 1, rows: [] }))
    withRlsContextMock.mockImplementationOnce(async (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({
      query: queryMock,
    }))

    const { deleteOverride } = await import('../supabase/functions/_backend/public/device/delete.ts')
    const c = createContext()
    const rawDeviceId = '  A1B2C3D4-1111-4111-8111-ABCDEF123456  '
    const trimmed = 'A1B2C3D4-1111-4111-8111-ABCDEF123456'
    const normalized = 'a1b2c3d4-1111-4111-8111-abcdef123456'

    const response = await deleteOverride(
      c,
      { app_id: 'com.example.app', device_id: rawDeviceId },
      { key: 'capg-key' } as any,
    )

    expect(response.status).toBe(200)
    expect(queryMock).toHaveBeenCalledWith(
      `DELETE FROM public.channel_devices WHERE app_id = $1 AND (device_id = ANY($2::text[]) OR LOWER(BTRIM(device_id, E' \\t\\r\\n')) = $3)`,
      ['com.example.app', [normalized, trimmed, rawDeviceId], normalized],
    )
    expect(syncLegacyChannelSelfOverrideDeleteForDeviceMock).toHaveBeenCalledWith(
      c,
      expect.anything(),
      'com.example.app',
      normalized,
    )
  })

  it.each([
    ['whitespace-only device_id', '   '],
    ['device_id containing NUL byte', 'device\u0000id'],
  ])('rejects %s in DELETE /device with 400 invalid_device_id', async (_label, deviceId) => {
    const { deleteOverride } = await import('../supabase/functions/_backend/public/device/delete.ts')
    const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
    const c = createContext()

    let thrown: unknown
    try {
      await deleteOverride(c, { app_id: 'com.example.app', device_id: deviceId }, { key: 'capg-key' } as any)
    }
    catch (error) {
      thrown = error
    }

    const response = await onError('api')(thrown, c)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_device_id' })
  })
})
