import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchAppStoreLiveVersion, partitionReleasedHoldVersions } from '../supabase/functions/_backend/utils/app_store_lookup.ts'
import { extractAutoHoldNativeVersion } from '../supabase/functions/_backend/utils/review_hold_auto.ts'

const {
  closeClientMock,
  getPgClientMock,
  getBuildRequestConfigRunMock,
  holdNativeVersionRunMock,
  listChannelsWithReviewHoldRunMock,
  releaseChannelReviewHoldVersionsRunMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  getPgClientMock: vi.fn(async () => ({ query: vi.fn() })),
  getBuildRequestConfigRunMock: vi.fn(),
  holdNativeVersionRunMock: vi.fn(),
  listChannelsWithReviewHoldRunMock: vi.fn(),
  releaseChannelReviewHoldVersionsRunMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: getPgClientMock,
  closeClient: closeClientMock,
}))

vi.mock('../supabase/functions/_backend/utils/queries.generated.ts', () => ({
  getBuildRequestConfig: { run: getBuildRequestConfigRunMock },
  holdNativeVersionOnIosProdChannels: { run: holdNativeVersionRunMock },
}))

vi.mock('../supabase/functions/_backend/triggers/queries.generated.ts', () => ({
  listChannelsWithReviewHold: { run: listChannelsWithReviewHoldRunMock },
  releaseChannelReviewHoldVersions: { run: releaseChannelReviewHoldVersionsRunMock },
}))

function fakeContext() {
  return {
    get: () => 'req-test',
  } as any
}

describe('auto-hold on succeeded iOS release builds', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('extracts nativeVersion only for iOS App Store release builds', () => {
    expect(extractAutoHoldNativeVersion({
      platform: 'ios',
      buildMode: 'release',
      buildConfig: { nativeVersion: '1.5.0' },
    })).toBe('1.5.0')

    expect(extractAutoHoldNativeVersion({
      platform: 'ios',
      buildMode: 'release',
      buildConfig: { iosDistribution: 'app_store', nativeVersion: ' 1.5.0 ' },
    })).toBe('1.5.0')

    expect(extractAutoHoldNativeVersion({
      platform: 'ios',
      buildMode: 'release',
      buildConfig: { iosDistribution: 'ad_hoc', nativeVersion: '1.5.0' },
    })).toBeNull()

    expect(extractAutoHoldNativeVersion({
      platform: 'ios',
      buildMode: 'release',
      buildConfig: { iosDistribution: 'unsigned', nativeVersion: '1.5.0' },
    })).toBeNull()

    expect(extractAutoHoldNativeVersion({
      platform: 'ios',
      buildMode: 'debug',
      buildConfig: { nativeVersion: '1.5.0' },
    })).toBeNull()

    expect(extractAutoHoldNativeVersion({
      platform: 'android',
      buildMode: 'release',
      buildConfig: { nativeVersion: '1.5.0' },
    })).toBeNull()
  })

  it('adds nativeVersion to active iOS production channels on transition to succeeded', async () => {
    const { autoHoldChannelsForSucceededBuild } = await import('../supabase/functions/_backend/utils/review_hold_auto.ts')
    getBuildRequestConfigRunMock.mockResolvedValueOnce({
      build_config: { iosDistribution: 'app_store', nativeVersion: '1.5.0' },
    })
    holdNativeVersionRunMock.mockResolvedValueOnce([
      { id: 10n, name: 'production' },
    ])

    const result = await autoHoldChannelsForSucceededBuild(fakeContext(), {
      jobId: 'job-123',
      appId: 'com.example.app',
      platform: 'ios',
      buildMode: 'release',
      previousStatus: 'running',
      effectiveStatus: 'succeeded',
    })

    expect(result).toEqual({ heldVersion: '1.5.0', updatedChannelCount: 1 })
    expect(holdNativeVersionRunMock).toHaveBeenCalledWith(expect.anything(), {
      appId: 'com.example.app',
      nativeVersion: '1.5.0',
    })
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('skips when build was already succeeded or failed without opening a DB client', async () => {
    const { autoHoldChannelsForSucceededBuild } = await import('../supabase/functions/_backend/utils/review_hold_auto.ts')

    const alreadyDone = await autoHoldChannelsForSucceededBuild(fakeContext(), {
      jobId: 'job-123',
      appId: 'com.example.app',
      platform: 'ios',
      buildMode: 'release',
      previousStatus: 'succeeded',
      effectiveStatus: 'succeeded',
    })
    expect(alreadyDone).toEqual({ heldVersion: null, updatedChannelCount: 0 })
    expect(getPgClientMock).not.toHaveBeenCalled()
  })
})

describe('App Store lookup and review-hold auto-release', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects invalid app IDs and parses live App Store versions cleanly', async () => {
    const invalid = await fetchAppStoreLiveVersion('https://evil.example/ssrf')
    expect(invalid).toEqual({ liveVersion: null, error: 'invalid_app_id' })

    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('https://itunes.apple.com/lookup?bundleId=com.example.app&country=us')
      return new Response(JSON.stringify({
        resultCount: 1,
        results: [{ bundleId: 'com.example.app', version: '1.5.0' }],
      }), { status: 200 })
    })

    const res = await fetchAppStoreLiveVersion('com.example.app', { fetchImpl: fetchMock as unknown as typeof fetch })
    expect(res).toEqual({ liveVersion: '1.5.0' })
  })

  it('releases held versions <= live App Store version and keeps newer versions held', () => {
    expect(partitionReleasedHoldVersions(['1.4.0', '1.5', '1.5.0', '1.6.0'], '1.5.0')).toEqual({
      released: ['1.4.0', '1.5', '1.5.0'],
      remaining: ['1.6.0'],
    })
    expect(partitionReleasedHoldVersions(['1.5.0'], '1.4.9')).toEqual({
      released: [],
      remaining: ['1.5.0'],
    })
  })

  it('sweeps channels grouped by app_id, deduplicates lookups, and releases only live versions', async () => {
    const { runReviewHoldReleaseSweep } = await import('../supabase/functions/_backend/triggers/cron_review_hold_release.ts')
    listChannelsWithReviewHoldRunMock.mockResolvedValueOnce([
      { id: 1n, app_id: 'com.example.one', name: 'production', review_hold_versions: ['1.5.0', '1.6.0'] },
      { id: 2n, app_id: 'com.example.one', name: 'staging', review_hold_versions: ['1.5.0'] },
      { id: 3n, app_id: 'com.example.two', name: 'production', review_hold_versions: ['2.0.0'] },
    ])
    releaseChannelReviewHoldVersionsRunMock.mockResolvedValue({ id: 1n, name: 'production', review_hold_versions: ['1.6.0'] })

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('com.example.one')) {
        return new Response(JSON.stringify({
          resultCount: 1,
          results: [{ bundleId: 'com.example.one', version: '1.5.0' }],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        resultCount: 1,
        results: [{ bundleId: 'com.example.two', version: '1.9.0' }],
      }), { status: 200 })
    })

    const summary = await runReviewHoldReleaseSweep(fakeContext(), {
      fetchImpl: fetchMock as unknown as typeof fetch,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(releaseChannelReviewHoldVersionsRunMock).toHaveBeenCalledTimes(2)
    expect(releaseChannelReviewHoldVersionsRunMock).toHaveBeenNthCalledWith(1, expect.anything(), {
      channelId: 1,
      appId: 'com.example.one',
      releasedVersions: ['1.5.0'],
    })
    expect(releaseChannelReviewHoldVersionsRunMock).toHaveBeenNthCalledWith(2, expect.anything(), {
      channelId: 2,
      appId: 'com.example.one',
      releasedVersions: ['1.5.0'],
    })
    expect(summary).toMatchObject({
      checkedApps: 2,
      releasedChannels: 2,
      releasedVersions: 2,
      lookupErrors: 0,
    })
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })
})
