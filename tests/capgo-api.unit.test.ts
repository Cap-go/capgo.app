import { FunctionsFetchError, FunctionsHttpError } from '../src/services/consoleClient'
import { describe, expect, it, vi } from 'vitest'
import {
  defaultRetriesForMethod,
  getCapgoApiErrorCode,
  invokeCapgoApi,
  isRetryableInvokeError,
  isRetryableStatus,
  retryBackoffMs,
} from '../src/services/capgoApi'

function httpError(body: unknown, status = 400) {
  return new FunctionsHttpError(new Response(body === null ? null : JSON.stringify(body), { status }))
}

describe('getCapgoApiErrorCode', () => {
  it.concurrent('returns 23505 from organization duplicate moreInfo messages', async () => {
    await expect(getCapgoApiErrorCode(httpError({
      error: 'cannot_create_org',
      message: 'Cannot create org',
      moreInfo: { error: 'duplicate key value violates unique constraint "orgs_name_key"' },
    }))).resolves.toBe('23505')
  })

  it.concurrent('returns top-level error codes when moreInfo is not a unique violation', async () => {
    await expect(getCapgoApiErrorCode(httpError({
      error: 'cannot_create_org',
      message: 'Cannot create org',
      moreInfo: { error: 'missing_org_super_admin_role' },
    }))).resolves.toBe('cannot_create_org')
  })
})

describe('retry policy', () => {
  it.concurrent.each([
    [429, true],
    [500, true],
    [502, true],
    [503, true],
    [504, true],
    [200, false],
    [201, false],
    [400, false],
    [401, false],
    [403, false],
    [404, false],
    [409, false],
  ])('isRetryableStatus(%i) is %s', (status, expected) => {
    expect(isRetryableStatus(status)).toBe(expected)
  })

  it.concurrent.each([
    ['GET', 2],
    ['get', 2],
    ['HEAD', 2],
    ['OPTIONS', 2],
    ['POST', 0],
    ['put', 0],
    ['PATCH', 0],
    ['DELETE', 0],
  ])('defaultRetriesForMethod(%s) is %i (never auto-retry mutations)', (method, expected) => {
    expect(defaultRetriesForMethod(method)).toBe(expected)
  })

  it.concurrent.each([
    ['FunctionsFetchError', new FunctionsFetchError(new Error('boom')), true],
    ['fetch TypeError', new TypeError('Failed to fetch'), true],
    ['edge send failure', new Error('Failed to send a request to the Edge Function'), true],
    ['HTTP 503', httpError(null, 503), true],
    ['HTTP 400', httpError(null, 400), false],
    ['non-transient error', new Error('Not authenticated'), false],
    ['null', null, false],
    ['undefined', undefined, false],
  ])('isRetryableInvokeError(%s) is %s', (_label, error, expected) => {
    expect(isRetryableInvokeError(error)).toBe(expected)
  })

  it.concurrent.each([0, 1, 2, 3, 10])('retryBackoffMs(%i) grows exponentially within jittered bounds', (attempt) => {
    const exponential = Math.min(3000, 300 * 2 ** attempt)
    const delay = retryBackoffMs(attempt)
    expect(delay).toBeGreaterThanOrEqual(exponential / 2)
    expect(delay).toBeLessThanOrEqual(exponential)
  })
})

describe('named retry exclusion', () => {
  const request = () => invokeCapgoApi('private/changelog/plugins', {
    method: 'GET',
    headers: { Authorization: 'Bearer test' },
    skipRetryOnError: 'changelog_plugins_failed',
  })

  it('returns an exhausted catalog response without replaying it or consuming its body', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ error: 'changelog_plugins_failed' }, { status: 502 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const { error } = await request()
      expect(fetchMock).toHaveBeenCalledOnce()
      expect(error).toBeInstanceOf(FunctionsHttpError)
      expect(await (error as FunctionsHttpError).context.json()).toEqual({ error: 'changelog_plugins_failed' })
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('still retries network errors and unrelated gateway failures', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
      .mockResolvedValueOnce(Response.json({ plugins: [] }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      expect(await request()).toEqual({ data: { plugins: [] }, error: null })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})

it('passes the caller signal to fetch and never replays an aborted GET', async () => {
  const controller = new AbortController()
  const fetchMock = vi.fn((_url: string, options: RequestInit) => {
    expect(options.signal).toBe(controller.signal)
    controller.abort()
    return Promise.reject(new TypeError('Failed to fetch'))
  })
  vi.stubGlobal('fetch', fetchMock)
  try {
    const { error } = await invokeCapgoApi('private/simulator/example', {
      method: 'GET',
      headers: { Authorization: 'Bearer test' },
      signal: controller.signal,
    })
    expect(error?.message).toBe('Request aborted')
    expect(fetchMock).toHaveBeenCalledOnce()
  }
  finally {
    vi.unstubAllGlobals()
  }
})
