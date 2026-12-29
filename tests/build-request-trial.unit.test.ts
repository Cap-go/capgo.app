import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestBuild, trialBuildOptions } from '../backend/functions/_backend/public/build/request.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const { mockRlsQuery, mockPgQuery } = vi.hoisted(() => ({ mockRlsQuery: vi.fn(), mockPgQuery: vi.fn() }))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) => run(mockPgClient(mockRlsQuery)),
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: async () => mockPgClient(mockPgQuery),
  closeClient: vi.fn(),
  withPgTransaction: async (pg: unknown, run: (client: unknown) => unknown) => run(pg),
}))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission: async () => true }))
vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: (_c: unknown, key: string) => key === 'BUILDER_URL' ? 'https://builder.example' : 'test-value',
  backgroundTask: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/publicApiUrl.ts', () => ({ getPublicApiUrl: () => 'https://api.example' }))
vi.mock('../backend/functions/_backend/public/build/concurrency.ts', () => ({
  assertNativeBuildConcurrencyAvailable: vi.fn(),
  getPlansUpgradeUrl: () => 'https://console.example/plans',
}))

const appId = 'com.example.trial'
const orgId = '00000000-0000-4000-8000-000000000099'
const apikey = { key: 'api-key-trial', user_id: 'user-trial' } as any
const eligible = { succeeded: false, attempts: 0, other_trial_apps: 0, user_other_trial_apps: 0 }

function context() {
  return { get: (key: string) => key === 'requestId' ? 'req-trial' : undefined, json: (body: unknown, status: number) => ({ body, status }) } as any
}

/** The trial insert answers `trialRow`; the other writes answer what a normal request gets. */
function answerQueries(trialRow: Record<string, unknown>) {
  mockRlsQuery.mockImplementation(async (text: string) => text.includes('FROM public.apps') ? { rows: [{ owner_org: orgId }] } : { rows: [{ allowed: false }] })
  mockPgQuery.mockImplementation(async (text: string) => text.includes('is_trial')
    ? { rows: [trialRow] }
    : { rows: [{ plan_name: 'Solo', native_build_queue_priority: 10 }] })
}

describe('trial build request', () => {
  let fetchMock: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mockRlsQuery.mockReset()
    mockPgQuery.mockReset()
    fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ jobId: 'job-trial', uploadUrl: 'https://builder.example/upload', status: 'reserved' }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sets the options that decide signing, publishing and output itself', () => {
    expect(trialBuildOptions('ios', { iosScheme: 'App', iosDistribution: 'app_store', submitToStoreReview: true, outputUploadEnabled: false, cliVersion: '9.0.0' }, 'release')).toEqual({
      iosScheme: 'App',
      cliVersion: '9.0.0',
      platform: 'ios',
      buildMode: 'release',
      iosDistribution: 'unsigned',
      outputUploadEnabled: true,
      outputRetentionSeconds: 0,
      skipBuildNumberBump: true,
      skipMarketingVersionBump: true,
      submitToStoreReview: false,
    })
    expect(trialBuildOptions('android', { androidFlavor: 'dev' }, 'debug')).toMatchObject({ androidFlavor: 'dev', platform: 'android', buildMode: 'debug' })
    expect(trialBuildOptions('android', {}, 'debug')).not.toHaveProperty('iosDistribution')
  })

  it('builds an Android debug trial without credentials and without the plan build time check', async () => {
    answerQueries({ ...eligible, id: 'build-1', status: 'pending' })

    const response = await requestBuild(context(), { app_id: appId, platform: 'android', build_mode: 'release', build_options: { buildMode: 'release', submitToStoreReview: true }, trial: true }, apikey) as any

    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ build_request_id: 'build-1', job_id: 'job-trial' })
    // The org is over its build time (allowed: false above), and the trial still goes through.
    expect(mockRlsQuery).not.toHaveBeenCalledWith(expect.stringContaining('is_allowed_action_org_action'), expect.anything())
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))
    expect(payload.buildCredentials).toEqual({})
    expect(payload.buildOptions).toMatchObject({ buildMode: 'debug', outputUploadEnabled: true, submitToStoreReview: false })
    const insert = mockPgQuery.mock.calls.find(([text]) => String(text).includes('is_trial'))!
    expect(insert[1]).toEqual(expect.arrayContaining([appId, orgId, 'debug', 3]))
  })

  it.each([
    [{ build_credentials: { ANDROID_KEYSTORE_FILE: 'x' } }],
    [{ use_stored_credentials: true }],
  ])('refuses a trial that brings credentials: %j', async (extra) => {
    answerQueries({ ...eligible, id: 'build-1', status: 'pending' })

    await expect(requestBuild(context(), { app_id: appId, platform: 'android', trial: true, ...extra }, apikey)).rejects.toMatchObject({
      cause: expect.objectContaining({ error: 'invalid_parameter' }),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [{ ...eligible, succeeded: true, attempts: 1 }, 409, 'trial_build_used'],
    [{ ...eligible, attempts: 3 }, 409, 'trial_build_used'],
    [{ ...eligible, other_trial_apps: 3 }, 409, 'trial_build_org_limit'],
    [{ ...eligible, user_other_trial_apps: 3 }, 409, 'trial_build_user_limit'],
    [eligible, 409, 'trial_build_in_progress'],
  ])('refuses a trial the limits do not allow: %j', async (row, status, error) => {
    answerQueries({ ...row, id: null, status: null })

    await expect(requestBuild(context(), { app_id: appId, platform: 'ios', trial: true }, apikey)).rejects.toMatchObject({
      status,
      cause: expect.objectContaining({ error, suppressDiscordAlert: true }),
    })
  })
})
