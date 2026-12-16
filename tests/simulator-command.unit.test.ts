import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commandSimulator, isSimulatorTimeoutError, SIMULATOR_STOPPED_MESSAGE } from '../supabase/functions/_backend/public/build/simulator.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  mockEnsureBuildPermission,
  mockExpireSimulatorSessions,
  mockGetBuildOwnerOrg,
  mockPostEmulator,
  mockWithSimulatorRead,
  mockRememberDeviceStop,
  mockSimulatorConfig,
} = vi.hoisted(() => ({
  mockEnsureBuildPermission: vi.fn(),
  mockExpireSimulatorSessions: vi.fn(),
  mockGetBuildOwnerOrg: vi.fn(),
  mockPostEmulator: vi.fn(),
  mockWithSimulatorRead: vi.fn(),
  mockRememberDeviceStop: vi.fn(),
  mockSimulatorConfig: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/build/concurrency.ts', () => ({
  expireSimulatorSessions: mockExpireSimulatorSessions,
  reserveSimulatorSlot: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/build/request.ts', () => ({
  ensureBuildPermission: mockEnsureBuildPermission,
  ensureBuildTimePlanAllowed: vi.fn(),
  getBuildOwnerOrg: mockGetBuildOwnerOrg,
}))

vi.mock('../supabase/functions/_backend/public/build/simulator_host.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/public/build/simulator_host.ts')>()
  return {
    ...actual,
    postEmulator: mockPostEmulator,
    withSimulatorRead: mockWithSimulatorRead,
    rememberDeviceStop: mockRememberDeviceStop,
    simulatorConfig: mockSimulatorConfig,
  }
})

const sessionId = '11111111-1111-4111-8111-111111111111'
const orgId = '22222222-2222-4222-8222-222222222222'
const userId = '33333333-3333-4333-8333-333333333333'
const appId = 'com.example.simulator-timeout'
const sessionUrl = 'https://sim.example.test/s/11111111-1111-4111-8111-111111111111/'
const principal = { role: 'authenticated', userId } as any

function makeContext() {
  return {
    get: () => 'req-simulator-command',
    json: (data: unknown, status = 200) => Response.json(data, { status }),
  } as any
}

async function catchHttpException(fn: () => Promise<unknown>): Promise<HTTPException> {
  try {
    await fn()
    throw new Error('Expected HTTPException to be thrown')
  }
  catch (error) {
    expect(error).toBeInstanceOf(HTTPException)
    return error as HTTPException
  }
}

describe('commandSimulator upstream timeout and network handling', () => {
  beforeEach(() => {
    mockEnsureBuildPermission.mockResolvedValue(undefined)
    mockGetBuildOwnerOrg.mockResolvedValue(orgId)
    mockSimulatorConfig.mockReturnValue({ accessKey: 'test-access-key', origin: 'https://sim.example.test' })
    mockWithSimulatorRead.mockImplementation(async (_c: unknown, run: (client: unknown) => Promise<unknown>) => run(mockPgClient(async () => ({
      rows: [{
        id: sessionId,
        app_id: appId,
        platform: 'ios',
        status: 'in-progress',
        url: sessionUrl,
        emulator_id: sessionId,
        started_at: '2026-12-04T12:00:00.000Z',
        device_stopped_at: null,
        requested_by: userId,
        max_duration_minutes: 40,
      }],
    }))))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('recognizes TimeoutError and AbortError instances', () => {
    expect(isSimulatorTimeoutError(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(true)
    expect(isSimulatorTimeoutError(new DOMException('The operation was aborted', 'AbortError'))).toBe(true)
    expect(isSimulatorTimeoutError(new TypeError('fetch failed'))).toBe(false)
    expect(isSimulatorTimeoutError(null)).toBe(false)
  })

  it('returns 504 simulator_timeout without alerting when the RPC fetch times out', async () => {
    const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw timeoutError
    }))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'devices' }, userId, principal),
    )

    expect(exception.status).toBe(504)
    expect(exception.cause).toMatchObject({
      error: 'simulator_timeout',
      moreInfo: { app_id: appId },
      originalCause: timeoutError,
      suppressDiscordAlert: true,
    })
  })

  it('returns 502 simulator_unavailable without alerting when the RPC fetch fails with a network error', async () => {
    const networkError = new TypeError('fetch failed')
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw networkError
    }))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'devices' }, userId, principal),
    )

    expect(exception.status).toBe(502)
    expect(exception.cause).toMatchObject({
      error: 'simulator_unavailable',
      moreInfo: { app_id: appId },
      originalCause: networkError,
      suppressDiscordAlert: true,
    })
  })

  it('returns 504 simulator_timeout without alerting when reading the RPC response body times out', async () => {
    const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw timeoutError
      },
    })))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'devices' }, userId, principal),
    )

    expect(exception.status).toBe(504)
    expect(exception.cause).toMatchObject({
      error: 'simulator_timeout',
      moreInfo: { app_id: appId },
      originalCause: timeoutError,
      suppressDiscordAlert: true,
    })
  })

  it('returns 504 simulator_timeout without alerting when fetching a screenshot artifact times out', async () => {
    const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/agent-device/rpc'))
        return Response.json({ result: { data: { ok: true } } })
      throw timeoutError
    }))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'screenshot' }, userId, principal),
    )

    expect(exception.status).toBe(504)
    expect(exception.cause).toMatchObject({
      error: 'simulator_timeout',
      moreInfo: { app_id: appId },
      originalCause: timeoutError,
      suppressDiscordAlert: true,
    })
  })

  it('returns 504 simulator_timeout without alerting when streaming a screenshot artifact times out', async () => {
    const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    const failingStream = new ReadableStream<Uint8Array>({
      pull() {
        throw timeoutError
      },
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/agent-device/rpc'))
        return Response.json({ result: { data: { ok: true } } })
      return new Response(failingStream, { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'screenshot' }, userId, principal),
    )

    expect(exception.status).toBe(504)
    expect(exception.cause).toMatchObject({
      error: 'simulator_timeout',
      moreInfo: { app_id: appId },
      originalCause: timeoutError,
      suppressDiscordAlert: true,
    })
  })

  it('returns 502 simulator_unavailable without alerting when fetching a screenshot artifact fails with a network error', async () => {
    const networkError = new TypeError('connection reset')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/agent-device/rpc'))
        return Response.json({ result: { data: { ok: true } } })
      throw networkError
    }))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'screenshot' }, userId, principal),
    )

    expect(exception.status).toBe(502)
    expect(exception.cause).toMatchObject({
      error: 'simulator_unavailable',
      moreInfo: { app_id: appId },
      originalCause: networkError,
      suppressDiscordAlert: true,
    })
  })

  it('still settles a stopped device on 409 even when reading the 409 response body times out', async () => {
    const timeoutError = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    const stoppedAt = '2026-12-04T12:05:00.000Z'
    mockPostEmulator.mockResolvedValue({
      status: 200,
      data: { id: sessionId, url: sessionUrl, status: 'stopped', finishedAt: stoppedAt },
    })
    mockRememberDeviceStop.mockResolvedValue(stoppedAt)
    mockExpireSimulatorSessions.mockResolvedValue(undefined)
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 409,
      json: async () => {
        throw timeoutError
      },
    })))

    const exception = await catchHttpException(() =>
      commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'devices' }, userId, principal),
    )

    expect(exception.status).toBe(400)
    expect(exception.cause).toMatchObject({
      error: 'invalid_request',
      message: SIMULATOR_STOPPED_MESSAGE,
    })
    expect(mockRememberDeviceStop).toHaveBeenCalledWith(expect.anything(), sessionId, stoppedAt)
    expect(mockExpireSimulatorSessions).toHaveBeenCalledWith(expect.anything(), orgId)
  })

  it('returns the command result and screenshot bytes when both simulator requests succeed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/agent-device/rpc'))
        return Response.json({ result: { data: { captured: true } } })
      return new Response(new Uint8Array([0xFF, 0xD8, 0xFF]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': '3' },
      })
    }))

    const response = await commandSimulator(makeContext(), sessionId, { app_id: appId, command: 'screenshot' }, userId, principal)
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      data: {
        id: sessionId,
        command: 'screenshot',
        result: { captured: true },
        image_base64: '/9j/',
        image_media_type: 'image/jpeg',
      },
    })
  })
})
