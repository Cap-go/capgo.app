import type { Context } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BENTO_BATCH_CHUNK_TIMEOUT_MS, BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS, BENTO_BATCH_EVENTS_MAX_SIZE, type BentoBatchOutcome, getBentoSubscriberEmailByUuid, parseBentoSubscriberEmail, sendClaimedBentoEvent, syncBentoSubscriberTags, trackBentoEvent, trackBentoEventBatch, trackBentoEvents, unsubscribeBento, updateBentoFields } from '../backend/functions/_backend/utils/bento.ts'

const { cloudlogErrMock, getEnvMock } = vi.hoisted(() => ({
  cloudlogErrMock: vi.fn(),
  getEnvMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: cloudlogErrMock,
  serializeError: (error: unknown) => error,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: getEnvMock,
}))

function configureBentoEnv() {
  getEnvMock.mockImplementation((_context: unknown, key: string) => {
    const values: Record<string, string> = {
      BENTO_PUBLISHABLE_KEY: 'publishable-key-value',
      BENTO_SECRET_KEY: 'secret-key-value',
      BENTO_SITE_UUID: 'site-uuid-value',
    }
    return values[key] ?? ''
  })
}

const fetchMock = vi.fn<(
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>>()

function createContext() {
  return {
    get: vi.fn(() => 'request-id'),
  } as unknown as Context
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status: 200,
  })
}

function queueAcknowledgement(body: unknown) {
  fetchMock.mockResolvedValueOnce(jsonResponse(body))
}

const subscriberUpdates = [
  {
    deleteSegments: [],
    email: 'first.user@example.com',
    segments: ['onboarding:awaiting_first_org'],
  },
  {
    deleteSegments: ['onboarding:awaiting_first_org'],
    email: 'second.user@example.com',
    segments: ['onboarding:first_org_recovery_suppressed'],
  },
]

const events = [
  { event: 'cli:command_invoked', data: { occurrence_count: 1 } },
  { event: 'cli:login_successful', data: { occurrence_count: 2 } },
]

describe('bento response acceptance and configuration', () => {
  beforeEach(() => {
    cloudlogErrMock.mockReset()
    fetchMock.mockReset()
    getEnvMock.mockReset()
    configureBentoEnv()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('syncBentoSubscriberTags', () => {
    it('accepts an acknowledgement for the exact subscriber count', async () => {
      queueAcknowledgement({ failed: 0, results: 2 })

      await expect(syncBentoSubscriberTags(createContext(), subscriberUpdates)).resolves.toBe(true)
    })

    it.each([
      ['zero results', { failed: 0, results: 0 }],
      ['a missing result count', { failed: 0 }],
      ['a missing failure count', { results: 2 }],
      ['a short result count', { failed: 0, results: 1 }],
      ['a malformed result count', { failed: 0, results: '2' }],
      ['a malformed acknowledgement', null],
      ['a non-zero failure count', { failed: 1, results: 2 }],
    ])('rejects %s', async (_label, acknowledgement) => {
      queueAcknowledgement(acknowledgement)

      await expect(syncBentoSubscriberTags(createContext(), subscriberUpdates)).resolves.toBe(false)
    })

    it('logs only numeric acknowledgement counts for a rejected subscriber batch', async () => {
      queueAcknowledgement({
        failed: 1,
        results: 2,
        email: 'private.user@example.com',
        observations: [{ token: 'private-observation-token' }],
        token: 'private-provider-token',
      })

      await expect(syncBentoSubscriberTags(createContext(), subscriberUpdates)).resolves.toBe(false)

      expect(cloudlogErrMock).toHaveBeenCalledWith({
        requestId: 'request-id',
        message: 'syncBentoSubscriberTags',
        error: { failed: 1, results: 2 },
      })
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private.user@example.com')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-observation-token')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-provider-token')
    })
  })

  it.each([401, 403])('allows retry after an explicit HTTP %i rejection', async (status) => {
    const send = () => sendClaimedBentoEvent(createContext(), 'event@example.com', {}, 'org:trial_card_added')
    fetchMock.mockResolvedValueOnce(new Response(null, { status }))
    await expect(send()).resolves.toBe('rejected')
    queueAcknowledgement({ failed: 0, results: 1 })
    await expect(send()).resolves.toBe('accepted')
  })

  it('distinguishes rejected events from ambiguous delivery for durable claims', async () => {
    const send = () => sendClaimedBentoEvent(createContext(), 'event@example.com', {}, 'org:trial_card_added')
    queueAcknowledgement({ failed: 0, results: 1 })
    await expect(send()).resolves.toBe('accepted')
    queueAcknowledgement({ failed: 1, results: 0 })
    await expect(send()).resolves.toBe('rejected')
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }))
    await expect(send()).resolves.toBe('rejected')
    fetchMock.mockRejectedValueOnce(new Error('connection lost'))
    await expect(send()).resolves.toBe('unknown')
    queueAcknowledgement({})
    await expect(send()).resolves.toBe('unknown')
  })

  describe('trackBentoEvent', () => {
    it('accepts an acknowledgement for exactly one event', async () => {
      queueAcknowledgement({ failed: 0, results: 1 })

      await expect(trackBentoEvent(
        createContext(),
        'event.user@example.com',
        { source: 'unit-test' },
        'user:created',
      )).resolves.toBe(true)
    })

    it.each([
      ['zero results', { failed: 0, results: 0 }],
      ['a missing result count', { failed: 0 }],
      ['a missing failure count', { results: 1 }],
      ['a malformed result count', { failed: 0, results: '1' }],
      ['a malformed acknowledgement', null],
      ['a non-zero failure count', { failed: 1, results: 1 }],
    ])('rejects %s', async (_label, acknowledgement) => {
      queueAcknowledgement(acknowledgement)

      await expect(trackBentoEvent(
        createContext(),
        'event.user@example.com',
        { source: 'unit-test' },
        'user:created',
      )).resolves.toBe(false)
    })
  })

  describe('trackBentoEvents', () => {
    it('accepts an empty configured batch without a request', async () => {
      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        [],
      )).resolves.toBe(true)

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('skips an unconfigured batch without a request', async () => {
      getEnvMock.mockReturnValue('')

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBeUndefined()

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('accepts an acknowledgement for the exact event count', async () => {
      queueAcknowledgement({ failed: 0, results: 2 })

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(true)
    })

    it('sends all events in one batch request', async () => {
      queueAcknowledgement({ failed: 0, results: 2 })

      await trackBentoEvents(createContext(), 'event.user@example.com', events)

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(JSON.parse(fetchMock.mock.calls[0]![1]?.body as string)).toEqual({
        events: [
          { type: 'cli:command_invoked', email: 'event.user@example.com', details: { occurrence_count: 1 } },
          { type: 'cli:login_successful', email: 'event.user@example.com', details: { occurrence_count: 2 } },
        ],
      })
    })

    it('never sends an empty field value, which Bento ignores', async () => {
      queueAcknowledgement({ failed: 0, results: 1 })

      await updateBentoFields(createContext(), 'event.user@example.com', {
        capgo_open_invites: '',
        preorg_app_name: '  ',
        preorg_intent: 'builder',
        security_updates_opt_in: false,
      })

      expect(JSON.parse(fetchMock.mock.calls[0]![1]?.body as string).events[0].fields).toEqual({
        capgo_open_invites: 'none',
        preorg_app_name: 'none',
        preorg_intent: 'builder',
        security_updates_opt_in: false,
      })
    })

    it('logs and rejects a failed request', async () => {
      const error = new Error('Bento request failed')
      fetchMock.mockRejectedValueOnce(error)

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)

      expect(cloudlogErrMock).toHaveBeenCalledWith({
        requestId: 'request-id',
        message: 'trackBentoEvents error',
        error,
      })
    })

    it('logs a non-2xx status without reading provider response data', async () => {
      const response = new Response(JSON.stringify({
        email: 'private.user@example.com',
        observations: [{ token: 'private-observation-token' }],
        token: 'private-provider-token',
      }), { status: 422 })
      const cancel = vi.spyOn(response.body!, 'cancel')
      fetchMock.mockResolvedValueOnce(response)

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)

      const loggedError = cloudlogErrMock.mock.calls[0]?.[0]?.error
      expect(cancel).toHaveBeenCalledOnce()
      expect(loggedError).toBeInstanceOf(Error)
      expect((loggedError as Error).message).toBe('Bento API error: 422')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private.user@example.com')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-observation-token')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-provider-token')
    })

    it('keeps the status-only error when rejected response cancellation fails', async () => {
      const response = new Response('private-provider-body', { status: 503 })
      const cancel = vi.spyOn(response.body!, 'cancel')
        .mockRejectedValueOnce(new Error('private-cancel-error'))
      fetchMock.mockResolvedValueOnce(response)

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)

      const loggedError = cloudlogErrMock.mock.calls[0]?.[0]?.error
      expect(cancel).toHaveBeenCalledOnce()
      expect(loggedError).toBeInstanceOf(Error)
      expect((loggedError as Error).message).toBe('Bento API error: 503')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-provider-body')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-cancel-error')
    })

    it('sanitizes invalid provider JSON without logging response data', async () => {
      fetchMock.mockResolvedValueOnce(new Response(
        '{"token":"private-provider-token", "observations": [',
        { status: 200 },
      ))

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)

      const loggedError = cloudlogErrMock.mock.calls[0]?.[0]?.error
      expect(loggedError).toBeInstanceOf(Error)
      expect((loggedError as Error).message).toBe('Bento API returned invalid JSON: 200')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-provider-token')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('observations')
    })

    it.each([
      ['typed counts', {
        failed: 1,
        results: 2,
        email: 'private.user@example.com',
        observations: [{ token: 'private-observation-token' }],
        token: 'private-provider-token',
      }, { failed: 1, results: 2 }],
      ['malformed counts', {
        failed: '1',
        results: '2',
        email: 'private.user@example.com',
        observations: [{ token: 'private-observation-token' }],
        token: 'private-provider-token',
      }, {}],
    ])('logs only an allowlisted summary for rejected batch %s', async (_label, acknowledgement, summary) => {
      queueAcknowledgement(acknowledgement)

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)

      expect(cloudlogErrMock).toHaveBeenCalledWith({
        requestId: 'request-id',
        message: 'trackBentoEvents',
        error: summary,
      })
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private.user@example.com')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-observation-token')
      expect(JSON.stringify(cloudlogErrMock.mock.calls)).not.toContain('private-provider-token')
    })

    it.each([
      ['a short result count', { failed: 0, results: 1 }],
      ['a non-zero failure count', { failed: 1, results: 2 }],
      ['a malformed acknowledgement', null],
    ])('rejects %s', async (_label, acknowledgement) => {
      queueAcknowledgement(acknowledgement)

      await expect(trackBentoEvents(
        createContext(),
        'event.user@example.com',
        events,
      )).resolves.toBe(false)
    })
  })

  describe('trackBentoEventBatch', () => {
    const multiEmailEvents = [
      { email: 'admin1@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.one' } },
      { email: 'admin2@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.one' } },
      { email: 'admin1@example.com', event: 'user:weekly_stats', data: { app_id: 'com.example.two' } },
    ]

    it('accepts an empty configured batch without a request', async () => {
      await expect(trackBentoEventBatch(createContext(), [])).resolves.toBe(true)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('skips an unconfigured batch without a request', async () => {
      getEnvMock.mockReturnValue('')

      await expect(trackBentoEventBatch(createContext(), multiEmailEvents)).resolves.toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('sends multi-email events in a single /api/v1/batch/events request', async () => {
      queueAcknowledgement({ failed: 0, results: 3 })

      await expect(trackBentoEventBatch(createContext(), multiEmailEvents)).resolves.toBe(true)

      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, init] = fetchMock.mock.calls[0]!
      expect(String(url)).toBe('https://app.bentonow.com/api/v1/batch/events?site_uuid=site-uuid-value')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        events: [
          { type: 'user:weekly_stats', email: 'admin1@example.com', details: { app_id: 'com.example.one' } },
          { type: 'user:weekly_stats', email: 'admin2@example.com', details: { app_id: 'com.example.one' } },
          { type: 'user:weekly_stats', email: 'admin1@example.com', details: { app_id: 'com.example.two' } },
        ],
      })
    })

    it('chunks batches larger than 1,000 events into <=1,000-event requests', async () => {
      const total = BENTO_BATCH_EVENTS_MAX_SIZE * 2 + 350
      const largeBatch = Array.from({ length: total }, (_, index) => ({
        email: `admin${(index % 10) + 1}@example.com`,
        event: 'user:weekly_stats',
        data: { index },
      }))
      queueAcknowledgement({ failed: 0, results: 1000 })
      queueAcknowledgement({ failed: 0, results: 1000 })
      queueAcknowledgement({ failed: 0, results: 350 })

      await expect(trackBentoEventBatch(createContext(), largeBatch)).resolves.toBe(true)

      expect(fetchMock).toHaveBeenCalledTimes(3)
      const chunkLengths = fetchMock.mock.calls.map(call =>
        (JSON.parse(String(call[1]?.body)) as { events: unknown[] }).events.length,
      )
      expect(chunkLengths).toEqual([1000, 1000, 350])
    })

    it('rewrites blank and whitespace-only field values to none for every event', async () => {
      queueAcknowledgement({ failed: 0, results: 2 })

      await expect(trackBentoEventBatch(createContext(), [
        {
          email: 'admin1@example.com',
          event: '$update_fields',
          fields: { capgo_open_invites: '', preorg_app_name: '   ', preorg_intent: 'builder', opt_in: false },
        },
        {
          email: 'admin2@example.com',
          event: '$update_fields',
          fields: { capgo_open_invites: '\t\n', count: 0 },
        },
      ])).resolves.toBe(true)

      const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as {
        events: Array<{ email: string, fields: Record<string, unknown> }>
      }
      expect(body.events[0]!.fields).toEqual({
        capgo_open_invites: 'none',
        preorg_app_name: 'none',
        preorg_intent: 'builder',
        opt_in: false,
      })
      expect(body.events[1]!.fields).toEqual({
        capgo_open_invites: 'none',
        count: 0,
      })
    })

    it('logs and returns false when one chunk gets HTTP 500 while still delivering remaining chunks', async () => {
      const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 50 }, (_, index) => ({
        email: `admin${index % 5}@example.com`,
        event: 'user:weekly_stats',
        data: { index },
      }))
      fetchMock.mockResolvedValueOnce(new Response('server error', { status: 500 }))
      queueAcknowledgement({ failed: 0, results: 50 })

      await expect(trackBentoEventBatch(createContext(), batch)).resolves.toBe(false)

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(cloudlogErrMock).toHaveBeenCalledOnce()
      const logged = cloudlogErrMock.mock.calls[0]?.[0] as { message?: string, error?: unknown } | undefined
      expect(logged?.message).toBe('trackBentoEventBatch error')
      expect((logged?.error as Error | undefined)?.message).toBe('Bento API error: 500')
    })

    it('logs and returns false when one chunk drops connection while still delivering remaining chunks', async () => {
      const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 25 }, (_, index) => ({
        email: `admin${index % 5}@example.com`,
        event: 'user:weekly_stats',
        data: { index },
      }))
      const networkErr = new Error('socket hang up')
      fetchMock.mockRejectedValueOnce(networkErr)
      queueAcknowledgement({ failed: 0, results: 25 })

      await expect(trackBentoEventBatch(createContext(), batch)).resolves.toBe(false)

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(cloudlogErrMock).toHaveBeenCalledWith({
        requestId: 'request-id',
        message: 'trackBentoEventBatch error',
        error: networkErr,
      })
    })

    it.each([401, 403, 200])('identifies explicit rejection on HTTP %i without exposing response data', async (status) => {
      const body = { results: 0, failed: multiEmailEvents.length, details: 'private' }
      fetchMock.mockResolvedValueOnce(Response.json(body, { status }))
      const onOutcome = vi.fn()
      await expect(trackBentoEventBatch(createContext(), multiEmailEvents, undefined, { onOutcome })).resolves.toBe(false)
      expect(onOutcome).toHaveBeenCalledWith(expect.objectContaining({
        retryable: true,
        rejection: status === 200 ? 'all events rejected' : `HTTP ${status}`,
      }))
      expect(JSON.stringify(onOutcome.mock.calls)).not.toContain('private')
    })

    it('stops immediately on HTTP 401/403 without sending remaining chunks', async () => {
      const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 10 }, (_, index) => ({
        email: `admin${index % 5}@example.com`,
        event: 'user:weekly_stats',
      }))
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }))

      await expect(trackBentoEventBatch(createContext(), batch)).resolves.toBe(false)

      expect(fetchMock).toHaveBeenCalledOnce()
    })

    it('skips all requests when signal is already aborted', async () => {
      const controller = new AbortController()
      controller.abort()

      await expect(trackBentoEventBatch(createContext(), multiEmailEvents, controller.signal)).resolves.toBe(false)

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('stops remaining chunks when signal aborts during an in-flight chunk', async () => {
      const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 10 }, (_, index) => ({
        email: `admin${index % 5}@example.com`,
        event: 'user:weekly_stats',
      }))
      const controller = new AbortController()
      fetchMock.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })
      }))

      const promise = trackBentoEventBatch(createContext(), batch, controller.signal)
      expect(fetchMock).toHaveBeenCalledOnce()
      controller.abort()
      await expect(promise).resolves.toBe(false)
      expect(fetchMock).toHaveBeenCalledOnce()
    })

    it('clears the per-chunk timeout timer when a batch settles (no DO timer leak)', async () => {
      vi.useFakeTimers()
      try {
        queueAcknowledgement({ failed: 0, results: 3 })

        await expect(trackBentoEventBatch(createContext(), multiEmailEvents)).resolves.toBe(true)

        expect(fetchMock).toHaveBeenCalledOnce()
        expect(fetchMock.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal)
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('times out a hung chunk, clears its timer, and still delivers later chunks', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 5 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        fetchMock.mockImplementationOnce((_input, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')), { once: true })
        }))
        queueAcknowledgement({ failed: 0, results: 5 })

        let outcome: BentoBatchOutcome | undefined
        const promise = trackBentoEventBatch(createContext(), batch, undefined, {
          chunkTimeoutMs: BENTO_BATCH_CHUNK_TIMEOUT_MS,
          onOutcome: (result) => {
            outcome = result
          },
        })

        expect(fetchMock).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(1)

        await vi.advanceTimersByTimeAsync(BENTO_BATCH_CHUNK_TIMEOUT_MS)

        await expect(promise).resolves.toBe(false)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 1,
          acceptedEvents: 5,
          failedChunks: 1,
          failedEvents: BENTO_BATCH_EVENTS_MAX_SIZE,
          retryable: false,
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('retries a chunk on HTTP 429 after Retry-After and clears all timers', async () => {
      vi.useFakeTimers()
      try {
        fetchMock.mockResolvedValueOnce(new Response(null, {
          status: 429,
          headers: { 'Retry-After': '2' },
        }))
        queueAcknowledgement({ failed: 0, results: 3 })

        const promise = trackBentoEventBatch(createContext(), multiEmailEvents)
        await vi.advanceTimersByTimeAsync(1_999)
        expect(fetchMock).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(1)
        await expect(promise).resolves.toBe(true)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(cloudlogErrMock).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('stops remaining chunks on persistent HTTP 429 instead of hammering Bento', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE * 3 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        fetchMock.mockImplementation(async () => new Response(null, {
          status: 429,
          headers: { 'Retry-After': '1' },
        }))

        let outcome: BentoBatchOutcome | undefined
        const promise = trackBentoEventBatch(createContext(), batch, undefined, {
          onOutcome: (result) => {
            outcome = result
          },
        })

        await vi.advanceTimersByTimeAsync(1_000)
        await expect(promise).resolves.toBe(false)
        // Initial POST + 1 bounded retry for chunk 1; chunks 2 and 3 are not sent.
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 0,
          acceptedEvents: 0,
          failedChunks: 3,
          failedEvents: BENTO_BATCH_EVENTS_MAX_SIZE * 3,
          retryable: true,
          rejection: 'HTTP 429',
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('stops immediately without retrying when HTTP 429 Retry-After exceeds the cap', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE * 2 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        fetchMock.mockResolvedValueOnce(new Response(null, {
          status: 429,
          headers: { 'Retry-After': '60' },
        }))

        let outcome: BentoBatchOutcome | undefined
        await expect(trackBentoEventBatch(createContext(), batch, undefined, {
          onOutcome: (result) => {
            outcome = result
          },
        })).resolves.toBe(false)

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 0,
          acceptedEvents: 0,
          failedChunks: 2,
          failedEvents: BENTO_BATCH_EVENTS_MAX_SIZE * 2,
          retryable: true,
          rejection: 'HTTP 429',
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('aborts cleanly during HTTP 429 backoff without leaking timers', async () => {
      vi.useFakeTimers()
      try {
        fetchMock.mockResolvedValueOnce(new Response(null, {
          status: 429,
          headers: { 'Retry-After': '3' },
        }))
        const controller = new AbortController()
        const promise = trackBentoEventBatch(createContext(), multiEmailEvents, controller.signal)
        await vi.advanceTimersByTimeAsync(100)
        expect(vi.getTimerCount()).toBe(1)

        controller.abort()
        await expect(promise).resolves.toBe(false)
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('marks partial batch rate-limit failure non-retryable after chunk 1 already succeeded', async () => {
      const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 5 }, (_, index) => ({
        email: `admin${index % 5}@example.com`,
        event: 'user:weekly_stats',
      }))
      queueAcknowledgement({ failed: 0, results: BENTO_BATCH_EVENTS_MAX_SIZE })
      fetchMock.mockResolvedValueOnce(new Response(null, {
        status: 429,
        headers: { 'Retry-After': '60' },
      }))

      let outcome: BentoBatchOutcome | undefined
      await expect(trackBentoEventBatch(createContext(), batch, undefined, {
        onOutcome: (result) => {
          outcome = result
        },
      })).resolves.toBe(false)

      expect(outcome).toEqual({
        acceptedChunks: 1,
        acceptedEvents: BENTO_BATCH_EVENTS_MAX_SIZE,
        failedChunks: 1,
        failedEvents: 5,
        retryable: false,
      })
    })

    it('stops a stalling multi-chunk batch at totalTimeoutMs after partial acceptance with zero leaked timers', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE * 6 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        // Chunk 1 succeeds immediately; chunks 2..N stall indefinitely.
        queueAcknowledgement({ failed: 0, results: BENTO_BATCH_EVENTS_MAX_SIZE })
        fetchMock.mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')), { once: true })
        }))

        let outcome: BentoBatchOutcome | undefined
        const promise = trackBentoEventBatch(createContext(), batch, undefined, {
          chunkTimeoutMs: BENTO_BATCH_CHUNK_TIMEOUT_MS,
          totalTimeoutMs: BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS,
          onOutcome: (result) => {
            outcome = result
          },
        })

        // Advance to totalTimeoutMs (25s): chunk 1 accepted (0s), chunk 2 times out (10s),
        // chunk 3 times out (20s), chunk 4 aborts at the 25s overall deadline; chunks 5 & 6 never run.
        await vi.advanceTimersByTimeAsync(BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS)

        await expect(promise).resolves.toBe(false)
        expect(fetchMock).toHaveBeenCalledTimes(4)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 1,
          acceptedEvents: BENTO_BATCH_EVENTS_MAX_SIZE,
          failedChunks: 5,
          failedEvents: BENTO_BATCH_EVENTS_MAX_SIZE * 5,
          retryable: false,
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('bounds slow 429 retry + chunk 2 stall to totalTimeoutMs without leaking timers', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 1 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        let attempt = 0
        fetchMock.mockImplementation((_input, init) => new Promise<Response>((resolve, reject) => {
          attempt++
          const onAbort = () => {
            clearTimeout(responseTimer)
            reject(init?.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'))
          }
          init?.signal?.addEventListener('abort', onAbort, { once: true })
          const responseTimer = setTimeout(() => {
            init?.signal?.removeEventListener('abort', onAbort)
            if (attempt === 1) {
              // Chunk 1 attempt 1 takes 9s then returns HTTP 429 with 5s Retry-After.
              resolve(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }))
            }
            else if (attempt === 2) {
              // Chunk 1 retry takes 9s then succeeds at t=23s (9 + 5 + 9).
              resolve(jsonResponse({ failed: 0, results: BENTO_BATCH_EVENTS_MAX_SIZE }))
            }
            else {
              // Chunk 2 takes 9s (would exceed 25s overall deadline if not capped to 2s remaining).
              resolve(jsonResponse({ failed: 0, results: 1 }))
            }
          }, 9_000)
        }))

        let outcome: BentoBatchOutcome | undefined
        const promise = trackBentoEventBatch(createContext(), batch, undefined, {
          chunkTimeoutMs: BENTO_BATCH_CHUNK_TIMEOUT_MS,
          totalTimeoutMs: BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS,
          onOutcome: (result) => {
            outcome = result
          },
        })

        // Advance to exactly 25s: chunk 1 accepted at 23s, chunk 2 capped to 2s remaining and aborted at 25s.
        await vi.advanceTimersByTimeAsync(BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS)

        await expect(promise).resolves.toBe(false)
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 1,
          acceptedEvents: BENTO_BATCH_EVENTS_MAX_SIZE,
          failedChunks: 1,
          failedEvents: 1,
          retryable: false,
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('skips 429 retry wait when Retry-After would exceed remaining totalTimeoutMs budget', async () => {
      vi.useFakeTimers()
      try {
        const batch = Array.from({ length: BENTO_BATCH_EVENTS_MAX_SIZE + 1 }, (_, index) => ({
          email: `admin${index % 5}@example.com`,
          event: 'user:weekly_stats',
        }))
        // Chunk 1 takes 23s and succeeds; chunk 2 returns 429 Retry-After: 5 with only 2s left.
        fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => {
          setTimeout(() => resolve(jsonResponse({ failed: 0, results: BENTO_BATCH_EVENTS_MAX_SIZE })), 23_000)
        }))
        fetchMock.mockResolvedValueOnce(new Response(null, {
          status: 429,
          headers: { 'Retry-After': '5' },
        }))

        let outcome: BentoBatchOutcome | undefined
        const promise = trackBentoEventBatch(createContext(), batch, undefined, {
          chunkTimeoutMs: 30_000,
          totalTimeoutMs: BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS,
          onOutcome: (result) => {
            outcome = result
          },
        })

        await vi.advanceTimersByTimeAsync(23_000)

        await expect(promise).resolves.toBe(false)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(vi.getTimerCount()).toBe(0)
        expect(outcome).toEqual({
          acceptedChunks: 1,
          acceptedEvents: BENTO_BATCH_EVENTS_MAX_SIZE,
          failedChunks: 1,
          failedEvents: 1,
          retryable: false,
        })
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('clears the batch deadline timer immediately when a batch succeeds within totalTimeoutMs', async () => {
      vi.useFakeTimers()
      try {
        queueAcknowledgement({ failed: 0, results: 3 })

        await expect(trackBentoEventBatch(createContext(), multiEmailEvents, undefined, {
          totalTimeoutMs: BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS,
        })).resolves.toBe(true)

        expect(fetchMock).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('does not create timers when caller signal is already aborted with totalTimeoutMs set', async () => {
      vi.useFakeTimers()
      try {
        const controller = new AbortController()
        controller.abort()

        await expect(trackBentoEventBatch(createContext(), multiEmailEvents, controller.signal, {
          totalTimeoutMs: BENTO_BATCH_DEFAULT_TOTAL_TIMEOUT_MS,
        })).resolves.toBe(false)

        expect(fetchMock).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })
  })

  describe('unsubscribeBento', () => {
    it('accepts an acknowledgement for exactly one command', async () => {
      queueAcknowledgement({ results: 1 })

      await expect(unsubscribeBento(createContext(), 'unsubscribed.user@example.com')).resolves.toBe(true)
    })

    it.each([
      ['zero results', { results: 0 }],
      ['a missing result count', {}],
      ['a malformed result count', { results: '1' }],
      ['a malformed acknowledgement', null],
    ])('rejects %s', async (_label, acknowledgement) => {
      queueAcknowledgement(acknowledgement)

      await expect(unsubscribeBento(createContext(), 'unsubscribed.user@example.com')).resolves.toBe(false)
    })
  })

  describe('getBentoSubscriberEmailByUuid', () => {
    const visitorUuid = '11111111-1111-4111-8111-111111111111'
    const visitorUuidHex = '11111111111141118111111111111111'

    it('returns the subscriber email from a single GET lookup for a dashed uuid hit', async () => {
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuid },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBe('user@example.com')

      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, init] = fetchMock.mock.calls[0]!
      expect(String(url)).toContain('/api/v1/fetch/subscribers')
      expect(String(url)).toContain(`uuid=${visitorUuid}`)
      expect(init?.method).toBe('GET')
      expect(init?.body).toBeUndefined()
    })

    it('returns the subscriber email from a single GET lookup for a 32-hex uuid hit', async () => {
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuidHex)).resolves.toBe('user@example.com')

      expect(fetchMock).toHaveBeenCalledOnce()
      expect(String(fetchMock.mock.calls[0]![0])).toContain(`uuid=${visitorUuidHex}`)
    })

    it('falls back from dashed uuid to 32-hex when the first lookup misses with 404', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBe('user@example.com')

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[0]![0])).toContain(`uuid=${visitorUuid}`)
      expect(String(fetchMock.mock.calls[1]![0])).toContain(`uuid=${visitorUuidHex}`)
    })

    it('falls back from 32-hex uuid to dashed when the first lookup misses with 404', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuid },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuidHex)).resolves.toBe('user@example.com')

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[0]![0])).toContain(`uuid=${visitorUuidHex}`)
      expect(String(fetchMock.mock.calls[1]![0])).toContain(`uuid=${visitorUuid}`)
    })

    it('treats 204 as a miss and falls back to the alternate format', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBe('user@example.com')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('returns null when Bento has no subscriber for either uuid format', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[0]![0])).toContain(`uuid=${visitorUuid}`)
      expect(String(fetchMock.mock.calls[1]![0])).toContain(`uuid=${visitorUuidHex}`)
    })

    it('stops immediately and returns undefined on a 500 error without trying the fallback', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }))

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeUndefined()
      expect(fetchMock).toHaveBeenCalledOnce()
    })

    it('stops immediately and returns undefined on a 429 error without trying the fallback', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }))

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeUndefined()
      expect(fetchMock).toHaveBeenCalledOnce()
    })

    it('returns undefined when the first lookup misses and the fallback returns 500', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }))

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeUndefined()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it.each([
      { data: null },
      { data: { attributes: { email: '   ' } } },
    ])('falls back when a 200 payload has no usable email (%o)', async (emptyPayload) => {
      queueAcknowledgement(emptyPayload)
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBe('user@example.com')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(String(fetchMock.mock.calls[0]![0])).toContain(`uuid=${visitorUuid}`)
      expect(String(fetchMock.mock.calls[1]![0])).toContain(`uuid=${visitorUuidHex}`)
    })

    it('passes one shared AbortSignal across both sequential fallback lookups by default', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBe('user@example.com')
      const firstSignal = fetchMock.mock.calls[0]![1]?.signal
      const secondSignal = fetchMock.mock.calls[1]![1]?.signal
      expect(firstSignal).toBeInstanceOf(AbortSignal)
      expect(secondSignal).toBe(firstSignal)
    })

    it('forwards an explicit AbortSignal across both sequential fallback lookups', async () => {
      const controller = new AbortController()
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
      queueAcknowledgement({
        data: {
          attributes: { email: 'User@Example.com', uuid: visitorUuidHex },
          id: '1',
          type: 'visitors',
        },
      })

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid, controller.signal)).resolves.toBe('user@example.com')
      expect(fetchMock.mock.calls[0]![1]?.signal).toBe(controller.signal)
      expect(fetchMock.mock.calls[1]![1]?.signal).toBe(controller.signal)
    })

    it('aborts a stalled lookup after the 10-second default timeout without trying the fallback', async () => {
      vi.useFakeTimers()
      try {
        let capturedSignal: AbortSignal | null | undefined
        fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
          capturedSignal = init?.signal
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
          })
        }))

        const lookupPromise = getBentoSubscriberEmailByUuid(createContext(), visitorUuid)
        await vi.advanceTimersByTimeAsync(10_000)

        await expect(lookupPromise).resolves.toBeUndefined()
        expect(capturedSignal?.aborted).toBe(true)
        expect(fetchMock).toHaveBeenCalledOnce()
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('preserves abort errors when reading a stalled response body instead of logging invalid JSON', async () => {
      const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
      const response = {
        ok: true,
        status: 200,
        json: () => Promise.reject(abortError),
      } as unknown as Response
      fetchMock.mockResolvedValueOnce(response)

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeUndefined()
      expect(cloudlogErrMock).toHaveBeenCalledWith({
        requestId: 'request-id',
        message: 'getBentoSubscriberEmailByUuid error',
        error: abortError,
      })
    })

    it('returns null without fetching for an invalid uuid', async () => {
      await expect(getBentoSubscriberEmailByUuid(createContext(), 'not-a-uuid')).resolves.toBeNull()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('returns undefined when Bento is not configured', async () => {
      getEnvMock.mockReturnValue('')

      await expect(getBentoSubscriberEmailByUuid(createContext(), visitorUuid)).resolves.toBeUndefined()
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('parseBentoSubscriberEmail', () => {
    it('reads JSON:API subscriber attributes', () => {
      expect(parseBentoSubscriberEmail({
        data: { attributes: { email: ' User@Example.com ' } },
      })).toBe('user@example.com')
    })

    it('returns null for missing or invalid payloads', () => {
      expect(parseBentoSubscriberEmail(null)).toBeNull()
      expect(parseBentoSubscriberEmail({ data: null })).toBeNull()
      expect(parseBentoSubscriberEmail({ data: { attributes: { email: 1 } } })).toBeNull()
    })
  })

  describe('abort signals', () => {
    const update = subscriberUpdates[1]!
    const eventsUrl = 'https://app.bentonow.com/api/v1/batch/events?site_uuid=site-uuid-value'

    it.each([
      ['subscriber synchronization', { failed: 0, results: 1 }, (c: Context, s: AbortSignal) => syncBentoSubscriberTags(c, update, s), '/api/v1/batch/subscribers', true],
      ['unsubscribe', { failed: 0, results: 1 }, (c: Context, s: AbortSignal) => unsubscribeBento(c, update.email, s), '/api/v1/fetch/commands', true],
      ['event batch tracking', { failed: 0, results: 2 }, (c: Context, s: AbortSignal) => trackBentoEvents(c, 'event.user@example.com', events, s), eventsUrl, true],
      ['field update', { failed: 0, results: 1 }, (c: Context, s: AbortSignal) => updateBentoFields(c, 'event.user@example.com', { preorg_intent: 'builder' }, s), eventsUrl, true],
      ['subscriber uuid lookup', { data: { attributes: { email: 'looked.up@example.com' } } }, (c: Context, s: AbortSignal) => getBentoSubscriberEmailByUuid(c, '11111111-1111-4111-8111-111111111111', s), '/api/v1/fetch/subscribers', 'looked.up@example.com'],
    ] as const)('forwards the optional %s signal to the exact Bento fetch', async (_label, response, operation, url, expected) => {
      queueAcknowledgement(response)
      const controller = new AbortController()
      await expect(operation(createContext(), controller.signal)).resolves.toBe(expected)
      expect(fetchMock).toHaveBeenCalledOnce()
      const [calledUrl, init] = fetchMock.mock.calls[0]!
      expect(String(calledUrl)).toContain(url)
      expect(init?.signal).toBe(controller.signal)
    })

    it('sends field updates through Bento update_fields', async () => {
      queueAcknowledgement({ failed: 0, results: 1 })
      await expect(updateBentoFields(createContext(), 'event.user@example.com', { preorg_intent: 'builder' })).resolves.toBe(true)
      expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
        events: [{ email: 'event.user@example.com', fields: { preorg_intent: 'builder' }, type: '$update_fields' }],
      })
    })

    it.each([
      ['event batch tracking', (c: Context, s: AbortSignal) => trackBentoEvents(c, update.email, [events[0]!], s)],
      ['subscriber synchronization', (c: Context, s: AbortSignal) => syncBentoSubscriberTags(c, update, s)],
      ['field update', (c: Context, s: AbortSignal) => updateBentoFields(c, update.email, { preorg_intent: 'builder' }, s)],
      ['unsubscribe', (c: Context, s: AbortSignal) => unsubscribeBento(c, update.email, s)],
    ])('settles %s as failed when its fetch is aborted', async (_label, operation) => {
      fetchMock.mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        if (!signal) {
          reject(new Error('missing abort signal'))
          return
        }
        const rejectAbort = () => reject(new DOMException('The operation was aborted', 'AbortError'))
        if (signal.aborted)
          rejectAbort()
        else
          signal.addEventListener('abort', rejectAbort, { once: true })
      }))
      const controller = new AbortController()
      const result = operation(createContext(), controller.signal)
      expect(fetchMock).toHaveBeenCalledOnce()
      controller.abort()
      await expect(result).resolves.toBe(false)
    })
  })
})
