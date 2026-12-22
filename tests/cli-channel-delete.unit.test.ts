import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  findChannel: vi.fn(),
  checkPreflight: vi.fn(),
  checkPermission: vi.fn(),
  delChannel: vi.fn(),
}))

vi.mock('../cli/src/api/app', () => ({
  check2FAComplianceForApp: state.checkPreflight,
  checkAppExistsAndHasPermissionOrgErr: state.checkPermission,
}))

vi.mock('../cli/src/api/channels', () => ({
  delChannel: state.delChannel,
  findChannel: state.findChannel,
  findVersionsLinkedToChannel: vi.fn(async () => ({ stable: null, rollout: null })),
  isVersionLinkedToOtherChannel: vi.fn(async () => false),
}))

vi.mock('../cli/src/api/cli-data', () => ({
  setBundlesDeleted: vi.fn(),
}))

vi.mock('../cli/src/api/versions', () => ({
  deleteAppVersion: vi.fn(),
}))

vi.mock('../cli/src/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../cli/src/utils')>()),
  createCapgoClient: vi.fn(async () => ({})),
  findSavedKey: vi.fn(() => 'test-key'),
  getAppId: (appId: string) => appId,
  getConfig: vi.fn(async () => ({})),
  getOrganizationId: vi.fn(async () => '00000000-0000-4000-8000-000000000001'),
  hasCliPermission: vi.fn(async () => false),
  invokeCapgoCliApi: vi.fn(),
  sendEvent: vi.fn(),
}))

const { deleteChannelInternal } = await import('../cli/src/channel/delete.ts')

beforeEach(() => {
  vi.clearAllMocks()
  state.checkPreflight.mockResolvedValue({ orgId: '00000000-0000-4000-8000-000000000001' })
})

describe('deleteChannelInternal', () => {
  it('rethrows lookup errors (such as HTTP 402) even when successIfNotFound is true', async () => {
    const billingError = Object.assign(new Error('Payment required'), { status: 402 })
    state.findChannel.mockResolvedValue({ data: null, error: billingError })

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      successIfNotFound: true,
    }, true)).rejects.toBe(billingError)
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it('returns true when lookup succeeds with no channel and successIfNotFound is true', async () => {
    state.findChannel.mockResolvedValue({ data: null, error: null })

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      successIfNotFound: true,
    }, true)).resolves.toBe(true)
    expect(state.delChannel).not.toHaveBeenCalled()
  })
})
