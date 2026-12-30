import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdvisoryFeed } from '../backend/functions/shared/security_advisory.ts'

const mockPgClient = { id: 'single-pg-client' }
const getPgClient = vi.hoisted(() => vi.fn())
const closeClient = vi.hoisted(() => vi.fn())
const loadAllAppsReportedPackages = vi.hoisted(() => vi.fn())
const getSecurityUpdatesOptInSummaryRun = vi.hoisted(() => vi.fn())
const loadSecurityAdvisoryFeed = vi.hoisted(() => vi.fn())
const loadSecurityAdvisoryBentoEmailStatsBatch = vi.hoisted(() => vi.fn())

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient,
  closeClient,
}))

vi.mock('../backend/functions/_backend/utils/app_native_packages.ts', () => ({
  loadAllAppsReportedPackages,
}))

vi.mock('../backend/functions/_backend/utils/queries.generated.ts', () => ({
  getSecurityUpdatesOptInSummary: {
    run: getSecurityUpdatesOptInSummaryRun,
  },
}))

vi.mock('../backend/functions/_backend/utils/security_advisory_feed.ts', () => ({
  loadSecurityAdvisoryFeed,
}))

vi.mock('../backend/functions/_backend/utils/security_advisory_bento_stats.ts', () => ({
  loadSecurityAdvisoryBentoEmailStatsBatch,
}))

const { buildAdminSecurityUpdatesTracking } = await import('../backend/functions/_backend/utils/security_advisory_admin_tracking.ts')

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleFeed: AdvisoryFeed = {
  generated_at: '2026-01-15T00:00:00.000Z',
  advisories: [
    {
      id: 'GHSA-0000-0000-0001',
      ghsa_id: 'GHSA-0000-0000-0001',
      title: 'Synthetic single-package advisory',
      severity: 'high',
      affected: [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
      ],
      fix_steps: 'Upgrade',
      published_at: '2026-01-15T00:00:00.000Z',
      url: 'https://capgo.app/security/',
    },
    {
      id: 'GHSA-0000-0000-0002',
      ghsa_id: 'GHSA-0000-0000-0002',
      title: 'Synthetic multi-package advisory',
      severity: 'moderate',
      affected: [
        { package: '@capacitor/core', affected_range: '>= 6.0.0, < 6.2.0', patched_version: '6.2.0' },
        { package: '@capgo/cli', affected_range: '< 2.0.0', patched_version: '2.0.0' },
      ],
      fix_steps: 'Upgrade both',
      published_at: '2026-01-10T00:00:00.000Z',
      url: 'https://capgo.app/security/',
    },
  ],
}

describe('buildAdminSecurityUpdatesTracking concurrency and PG client reuse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPgClient.mockResolvedValue(mockPgClient)
    loadSecurityAdvisoryFeed.mockResolvedValue(sampleFeed)
  })

  it('runs DB queries sequentially on a single PG client while overlapping DB work with Bento batch stats', async () => {
    const appsDeferred = deferred<Map<string, Map<string, string>>>()
    const optInDeferred = deferred<{ users_opted_in: number | null, orgs_opted_in: number | null, apps_in_opted_in_orgs: number | null }>()
    const bentoDeferred = deferred<Map<string, { sent: number, delivered: number, opened: number, opt_outs: number, bento_configured: boolean, partial: boolean }>>()

    loadAllAppsReportedPackages.mockReturnValue(appsDeferred.promise)
    getSecurityUpdatesOptInSummaryRun.mockReturnValue(optInDeferred.promise)
    loadSecurityAdvisoryBentoEmailStatsBatch.mockReturnValue(bentoDeferred.promise)

    const ctx = {} as never
    const pending = buildAdminSecurityUpdatesTracking(ctx)

    // First DB query overlaps with independent Bento HTTP fetch, while second DB query waits
    await vi.waitFor(() => {
      expect(loadAllAppsReportedPackages).toHaveBeenCalledTimes(1)
      expect(loadSecurityAdvisoryBentoEmailStatsBatch).toHaveBeenCalledTimes(1)
    })

    expect(getPgClient).toHaveBeenCalledTimes(1)
    expect(loadAllAppsReportedPackages).toHaveBeenCalledWith(mockPgClient)
    expect(getSecurityUpdatesOptInSummaryRun).not.toHaveBeenCalled()
    expect(closeClient).not.toHaveBeenCalled()

    appsDeferred.resolve(new Map([
      ['com.example.one', new Map([['@capacitor/core', '6.1.0'], ['@capgo/cli', '2.0.0']])],
      ['com.example.two', new Map([['@capacitor/core', '6.2.0'], ['@capgo/cli', '2.0.0']])],
    ]))

    // Second DB query starts on the same PG client only after the first completes, still overlapping Bento
    await vi.waitFor(() => {
      expect(getSecurityUpdatesOptInSummaryRun).toHaveBeenCalledTimes(1)
    })
    expect(getSecurityUpdatesOptInSummaryRun).toHaveBeenCalledWith(mockPgClient)
    expect(closeClient).not.toHaveBeenCalled()

    optInDeferred.resolve({
      users_opted_in: 12,
      orgs_opted_in: 4,
      apps_in_opted_in_orgs: null,
    })

    // PG client closes as soon as the sequential DB work finishes, even while Bento is still pending
    await vi.waitFor(() => {
      expect(closeClient).toHaveBeenCalledTimes(1)
    })
    expect(closeClient).toHaveBeenCalledWith(ctx, mockPgClient)

    bentoDeferred.resolve(new Map([
      ['GHSA-0000-0000-0001', { sent: 5, delivered: 4, opened: 3, opt_outs: 1, bento_configured: true, partial: false }],
    ]))

    const response = await pending

    expect(closeClient).toHaveBeenCalledTimes(1)
    expect(response.opt_in).toEqual({
      users_opted_in: 12,
      orgs_opted_in: 4,
      apps_in_opted_in_orgs: 0,
    })
    expect(response.adoption_scope.apps_total).toBe(2)
    expect(response.advisories[0]?.email).toEqual({
      sent: 5,
      delivered: 4,
      opened: 3,
      opt_outs: 1,
      bento_configured: true,
      partial: false,
    })
    // Missing Bento entry falls back to partial: true zeros
    expect(response.advisories[1]?.email).toEqual({
      sent: 0,
      delivered: 0,
      opened: 0,
      opt_outs: 0,
      bento_configured: true,
      partial: true,
    })
    expect(response.adoption_by_advisory['GHSA-0000-0000-0001']).toEqual({
      apps_patched: 1,
      apps_vulnerable: 1,
      apps_unknown: 0,
      apps_relevant: 2,
    })
    expect(response.adoption_by_advisory['GHSA-0000-0000-0002']).toEqual({
      apps_patched: 1,
      apps_vulnerable: 1,
      apps_unknown: 0,
      apps_relevant: 2,
    })
  })

  it('closes the PG client without starting the second query when the first DB query rejects', async () => {
    const appsDeferred = deferred<Map<string, Map<string, string>>>()

    loadAllAppsReportedPackages.mockReturnValue(appsDeferred.promise)
    loadSecurityAdvisoryBentoEmailStatsBatch.mockResolvedValue(new Map())

    const ctx = {} as never
    const pending = buildAdminSecurityUpdatesTracking(ctx)

    await vi.waitFor(() => {
      expect(loadAllAppsReportedPackages).toHaveBeenCalledTimes(1)
    })

    appsDeferred.reject(new Error('apps query failed'))

    await expect(pending).rejects.toThrow('apps query failed')
    expect(getSecurityUpdatesOptInSummaryRun).not.toHaveBeenCalled()
    expect(closeClient).toHaveBeenCalledTimes(1)
    expect(closeClient).toHaveBeenCalledWith(ctx, mockPgClient)
  })

  it('rejects immediately when DB work fails without waiting for an in-flight Bento scan', async () => {
    const appsDeferred = deferred<Map<string, Map<string, string>>>()
    const bentoDeferred = deferred<Map<string, { sent: number, delivered: number, opened: number, opt_outs: number, bento_configured: boolean, partial: boolean }>>()

    loadAllAppsReportedPackages.mockReturnValue(appsDeferred.promise)
    loadSecurityAdvisoryBentoEmailStatsBatch.mockReturnValue(bentoDeferred.promise)

    const ctx = {} as never
    const pending = buildAdminSecurityUpdatesTracking(ctx)

    await vi.waitFor(() => {
      expect(loadAllAppsReportedPackages).toHaveBeenCalledTimes(1)
      expect(loadSecurityAdvisoryBentoEmailStatsBatch).toHaveBeenCalledTimes(1)
    })

    appsDeferred.reject(new Error('db unavailable'))

    // Rejects immediately while bentoDeferred is still unsettled
    await expect(pending).rejects.toThrow('db unavailable')
    expect(getSecurityUpdatesOptInSummaryRun).not.toHaveBeenCalled()
    expect(closeClient).toHaveBeenCalledTimes(1)
    expect(closeClient).toHaveBeenCalledWith(ctx, mockPgClient)

    // Settle Bento after the fast failure to verify no unhandled errors occur
    bentoDeferred.resolve(new Map())
  })

  it('closes the PG client when the second DB query rejects', async () => {
    loadAllAppsReportedPackages.mockResolvedValue(new Map())
    getSecurityUpdatesOptInSummaryRun.mockRejectedValue(new Error('opt-in query failed'))
    loadSecurityAdvisoryBentoEmailStatsBatch.mockResolvedValue(new Map())

    const ctx = {} as never
    await expect(buildAdminSecurityUpdatesTracking(ctx)).rejects.toThrow('opt-in query failed')
    expect(closeClient).toHaveBeenCalledTimes(1)
    expect(closeClient).toHaveBeenCalledWith(ctx, mockPgClient)
  })
})
