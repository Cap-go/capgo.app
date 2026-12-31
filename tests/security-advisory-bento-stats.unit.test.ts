import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BentoApiError } from '../backend/functions/_backend/utils/bento.ts'
import {
  loadSecurityAdvisoryBentoEmailStats,
  loadSecurityAdvisoryBentoEmailStatsBatch,
  SECURITY_ADVISORY_EMAIL_DELIVERED_EVENT,
  SECURITY_ADVISORY_EMAIL_OPENED_EVENT,
  SECURITY_ADVISORY_EMAIL_OPT_OUT_EVENT,
  SECURITY_ADVISORY_EMAIL_SENT_EVENT,
} from '../backend/functions/_backend/utils/security_advisory_bento_stats.ts'

const bentoGet = vi.hoisted(() => vi.fn())
const isBentoConfigured = vi.hoisted(() => vi.fn(() => true))

vi.mock('../backend/functions/_backend/utils/bento.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/bento.ts')>()
  return {
    ...actual,
    bentoGet,
    isBentoConfigured,
  }
})

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: () => 'site-uuid',
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => error,
}))

function context() {
  return {
    get: () => undefined,
    env: {},
  } as never
}

const emptyExportPage = { data: [], meta: { next_cursor: null, truncated: false } }

describe('loadSecurityAdvisoryBentoEmailStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isBentoConfigured.mockReturnValue(true)
  })

  it('returns zeros when Bento is not configured', async () => {
    isBentoConfigured.mockReturnValue(false)
    const stats = await loadSecurityAdvisoryBentoEmailStats(context(), 'GHSA-example-0001')
    expect(stats.bento_configured).toBe(false)
    expect(stats.sent).toBe(0)
  })

  it('counts sent events that match the advisory ghsa_id in details', async () => {
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT) {
        return Promise.resolve({
          data: [
            {
              attributes: {
                email: 'user@example.com',
                data: { details: { ghsa_id: 'GHSA-example-0001' } },
              },
            },
            {
              attributes: {
                email: 'other@example.com',
                data: { details: { ghsa_id: 'GHSA-other-0002' } },
              },
            },
          ],
          meta: { next_cursor: null, truncated: false },
        })
      }
      return Promise.resolve(emptyExportPage)
    })

    const stats = await loadSecurityAdvisoryBentoEmailStats(context(), 'GHSA-example-0001')
    expect(stats.sent).toBe(1)
    expect(stats.bento_configured).toBe(true)
    expect(bentoGet.mock.calls[0]?.[2]).toBe('site-uuid')
    expect(bentoGet.mock.calls[0]?.[3]?.type).toBe(SECURITY_ADVISORY_EMAIL_SENT_EVENT)
  })

  it('keeps partial counts when a later export page fails', async () => {
    let sentCalls = 0
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT) {
        sentCalls++
        if (sentCalls === 1) {
          return Promise.resolve({
            data: [
              {
                attributes: {
                  email: 'user@example.com',
                  data: { details: { ghsa_id: 'GHSA-example-0001' } },
                },
              },
            ],
            meta: { next_cursor: 'cursor-2', truncated: false },
          })
        }
        return Promise.resolve(null)
      }
      return Promise.resolve(emptyExportPage)
    })

    const stats = await loadSecurityAdvisoryBentoEmailStats(context(), 'GHSA-example-0001')
    expect(stats.sent).toBe(1)
    expect(stats.partial).toBe(true)
  })
})

describe('loadSecurityAdvisoryBentoEmailStatsBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    isBentoConfigured.mockReturnValue(true)
  })

  it('scans each event type once for multiple advisories', async () => {
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT) {
        return Promise.resolve({
          data: [
            {
              attributes: {
                email: 'a@example.com',
                data: { details: { ghsa_id: 'GHSA-example-0001' } },
              },
            },
            {
              attributes: {
                email: 'b@example.com',
                data: { details: { ghsa_id: 'GHSA-other-0002' } },
              },
            },
          ],
          meta: { next_cursor: null, truncated: false },
        })
      }
      return Promise.resolve(emptyExportPage)
    })

    const batch = await loadSecurityAdvisoryBentoEmailStatsBatch(context(), [
      'GHSA-example-0001',
      'GHSA-other-0002',
    ])
    expect(batch.get('GHSA-EXAMPLE-0001')?.sent).toBe(1)
    expect(batch.get('GHSA-OTHER-0002')?.sent).toBe(1)
    const sentCalls = bentoGet.mock.calls.filter(call => call[3]?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT)
    expect(sentCalls).toHaveLength(1)
  })

  it('retries once on 429 and marks partial when export stays unavailable', async () => {
    vi.clearAllMocks()
    isBentoConfigured.mockReturnValue(true)
    vi.useFakeTimers()
    let attempts = 0
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type !== SECURITY_ADVISORY_EMAIL_SENT_EVENT)
        return Promise.resolve(emptyExportPage)
      attempts++
      if (attempts === 1)
        return Promise.reject(new BentoApiError(429, 0))
      return Promise.resolve(null)
    })

    const pending = loadSecurityAdvisoryBentoEmailStatsBatch(context(), ['GHSA-example-0001'])
    await vi.advanceTimersByTimeAsync(1_500)
    const batch = await pending
    expect(attempts).toBe(2)
    expect(batch.get('GHSA-EXAMPLE-0001')?.partial).toBe(true)
    vi.useRealTimers()
  })

  it('scans all 4 event types sequentially with at most 1 export in flight', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const callOrder: string[] = []
    const pendingResolvers: Array<{ eventType: string, resolve: (value: unknown) => void }> = []

    bentoGet.mockImplementation((_c, _path, _site, query) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      const eventType = String(query?.type)
      callOrder.push(eventType)
      return new Promise((resolve) => {
        pendingResolvers.push({
          eventType,
          resolve: (value) => {
            inFlight--
            resolve(value)
          },
        })
      })
    })

    const pending = loadSecurityAdvisoryBentoEmailStatsBatch(context(), ['GHSA-0000-0000-0001'])

    const expectedOrder = [
      SECURITY_ADVISORY_EMAIL_SENT_EVENT,
      SECURITY_ADVISORY_EMAIL_DELIVERED_EVENT,
      SECURITY_ADVISORY_EMAIL_OPENED_EVENT,
      SECURITY_ADVISORY_EMAIL_OPT_OUT_EVENT,
    ]

    for (let i = 0; i < expectedOrder.length; i++) {
      await vi.waitFor(() => {
        expect(pendingResolvers).toHaveLength(i + 1)
      })
      // Strictly one export request in flight to stay under Bento's 2-export site limit
      expect(inFlight).toBe(1)
      expect(pendingResolvers[i]!.eventType).toBe(expectedOrder[i])

      pendingResolvers[i]!.resolve({
        data: [
          {
            attributes: {
              email: 'a@example.com',
              data: { details: { ghsa_id: 'GHSA-0000-0000-0001' } },
            },
          },
        ],
        meta: { next_cursor: null, truncated: expectedOrder[i] === SECURITY_ADVISORY_EMAIL_OPENED_EVENT },
      })
    }

    const batch = await pending
    expect(maxInFlight).toBe(1)
    expect(callOrder).toEqual(expectedOrder)
    expect(batch.get('GHSA-0000-0000-0001')).toEqual({
      sent: 1,
      delivered: 1,
      opened: 1,
      opt_outs: 1,
      bento_configured: true,
      partial: true,
    })
  })

  it('matches all details and nested advisory GHSA shapes without double-counting', async () => {
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT) {
        return Promise.resolve({
          data: [
            // Direct ghsa_id with mixed case and whitespace
            { attributes: { data: { details: { ghsa_id: '  ghsa-0000-0000-0001 ' } } } },
            // CamelCase ghsaId
            { attributes: { data: { details: { ghsaId: 'GHSA-0000-0000-0001' } } } },
            // advisory_id
            { attributes: { data: { details: { advisory_id: 'GHSA-0000-0000-0002' } } } },
            // Nested advisory.ghsa_id
            { attributes: { data: { details: { advisory: { ghsa_id: 'GHSA-0000-0000-0002' } } } } },
            // Nested advisory.id with empty top-level ghsa_id
            { attributes: { data: { details: { ghsa_id: '   ', advisory: { id: 'GHSA-0000-0000-0003' } } } } },
            // Same ID in both top-level and nested -> must count ONCE, not twice
            { attributes: { data: { details: { ghsa_id: 'GHSA-0000-0000-0001', advisory: { ghsa_id: 'ghsa-0000-0000-0001' } } } } },
            // Different IDs in top-level and nested -> must count once for each matching bucket
            { attributes: { data: { details: { ghsa_id: 'GHSA-0000-0000-0002', advisory: { id: 'GHSA-0000-0000-0003' } } } } },
            // Unmatched / malformed rows safely ignored
            { attributes: { data: { details: { ghsa_id: 'GHSA-0000-0000-9999' } } } },
            { attributes: { data: { details: null } } },
            { attributes: {} },
          ],
          meta: { next_cursor: null, truncated: false },
        })
      }
      if (query?.type === SECURITY_ADVISORY_EMAIL_DELIVERED_EVENT) {
        return Promise.resolve({
          data: [
            { attributes: { data: { details: { ghsa_id: 'GHSA-0000-0000-0001' } } } },
          ],
          meta: { next_cursor: null, truncated: false },
        })
      }
      return Promise.resolve(emptyExportPage)
    })

    const batch = await loadSecurityAdvisoryBentoEmailStatsBatch(context(), [
      ' ghsa-0000-0000-0001 ',
      'GHSA-0000-0000-0001',
      'GHSA-0000-0000-0002',
      'GHSA-0000-0000-0003',
      '   ',
    ])

    expect(batch.size).toBe(3)
    expect(batch.get('GHSA-0000-0000-0001')).toEqual({
      sent: 3,
      delivered: 1,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: false,
    })
    expect(batch.get('GHSA-0000-0000-0002')).toEqual({
      sent: 3,
      delivered: 0,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: false,
    })
    expect(batch.get('GHSA-0000-0000-0003')).toEqual({
      sent: 2,
      delivered: 0,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: false,
    })
  })

  it('preserves surviving event-type counts and marks partial when one event type fails', async () => {
    bentoGet.mockImplementation((_c, _path, _site, query) => {
      if (query?.type === SECURITY_ADVISORY_EMAIL_SENT_EVENT) {
        return Promise.resolve({
          data: [{ attributes: { data: { details: { ghsa_id: 'GHSA-0000-0000-0001' } } } }],
          meta: { next_cursor: null, truncated: false },
        })
      }
      if (query?.type === SECURITY_ADVISORY_EMAIL_OPT_OUT_EVENT)
        return Promise.reject(new Error('unexpected transport error'))
      return Promise.resolve(emptyExportPage)
    })

    const batch = await loadSecurityAdvisoryBentoEmailStatsBatch(context(), ['GHSA-0000-0000-0001'])
    expect(batch.get('GHSA-0000-0000-0001')).toEqual({
      sent: 1,
      delivered: 0,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: true,
    })
  })
})
