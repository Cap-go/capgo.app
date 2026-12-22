import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  fetchCliChannels: vi.fn(),
  checkPreflight: vi.fn(),
  checkPermission: vi.fn(),
  hasCliPermission: vi.fn(async () => false),
  delChannel: vi.fn(),
  deleteAppVersion: vi.fn(),
  setBundlesDeleted: vi.fn(async (): Promise<string[]> => []),
}))

vi.mock('../cli/src/api/app', () => ({
  check2FAComplianceForApp: state.checkPreflight,
  checkAppExistsAndHasPermissionOrgErr: state.checkPermission,
}))

vi.mock('../cli/src/api/channels', async importOriginal => ({
  ...(await importOriginal<typeof import('../cli/src/api/channels')>()),
  delChannel: state.delChannel,
}))

vi.mock('../cli/src/api/cli-data', () => ({
  fetchCliChannels: state.fetchCliChannels,
  setBundlesDeleted: state.setBundlesDeleted,
}))

vi.mock('../cli/src/api/versions', () => ({
  deleteAppVersion: state.deleteAppVersion,
}))

vi.mock('../cli/src/utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../cli/src/utils')>()),
  createCapgoClient: vi.fn(async () => ({})),
  findSavedKey: vi.fn(() => 'test-key'),
  getAppId: (appId: string) => appId,
  getConfig: vi.fn(async () => ({})),
  getOrganizationId: vi.fn(async () => '00000000-0000-4000-8000-000000000001'),
  hasCliPermission: state.hasCliPermission,
  invokeCapgoCliApi: vi.fn(),
  sendEvent: vi.fn(),
}))

const { deleteChannelInternal } = await import('../cli/src/channel/delete.ts')

beforeEach(() => {
  vi.clearAllMocks()
  state.checkPreflight.mockResolvedValue({ orgId: '00000000-0000-4000-8000-000000000001' })
  state.hasCliPermission.mockResolvedValue(false)
  state.setBundlesDeleted.mockResolvedValue([])
})

describe('deleteChannelInternal', () => {
  it('rethrows lookup errors (such as HTTP 402) even when successIfNotFound is true', async () => {
    const billingError = Object.assign(new Error('Payment required'), { status: 402 })
    state.fetchCliChannels.mockRejectedValue(billingError)

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: false,
      successIfNotFound: true,
    }, true)).rejects.toBe(billingError)
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it('returns true when lookup succeeds with no channel and successIfNotFound is true', async () => {
    state.fetchCliChannels.mockResolvedValue([])

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: false,
      successIfNotFound: true,
    }, true)).resolves.toBe(true)
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it('performs no mutations when isVersionLinkedToOtherChannel fails with HTTP 402', async () => {
    const billingError = Object.assign(new Error('Payment required'), { status: 402 })
    state.hasCliPermission.mockResolvedValue(true)
    const channelRow = {
      name: 'preview',
      version_info: { id: 101, name: '1.0.0' },
      rollout_version_info: { id: 102, name: '1.1.0' },
    }
    state.fetchCliChannels
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockRejectedValueOnce(billingError)

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: true,
      successIfNotFound: false,
    }, true)).rejects.toBe(billingError)
    expect(state.deleteAppVersion).not.toHaveBeenCalled()
    expect(state.setBundlesDeleted).not.toHaveBeenCalled()
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it('rethrows the original error when bundle deletion rollback restores every soft-deleted bundle', async () => {
    const deleteError = Object.assign(new Error('Delete failed'), { status: 500 })
    state.hasCliPermission.mockResolvedValue(true)
    const channelRow = {
      name: 'preview',
      version_info: { id: 101, name: '1.0.0' },
      rollout_version_info: { id: 102, name: '1.1.0' },
    }
    state.fetchCliChannels
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
    state.deleteAppVersion
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(deleteError)
    state.setBundlesDeleted.mockResolvedValueOnce(['1.0.0'])

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: true,
      successIfNotFound: false,
    }, true)).rejects.toBe(deleteError)
    expect(state.setBundlesDeleted).toHaveBeenCalledWith(expect.anything(), 'com.example.app', ['1.0.0'], false)
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it.each([
    ['returns no restored names', () => state.setBundlesDeleted.mockResolvedValueOnce([])],
    ['rejects with HTTP 402', () => state.setBundlesDeleted.mockRejectedValueOnce(Object.assign(new Error('Payment required'), { status: 402 }))],
  ])('surfaces incomplete rollback alongside the original error when restore %s', async (_label, mockRestore) => {
    const deleteError = Object.assign(new Error('Delete failed'), { status: 500 })
    state.hasCliPermission.mockResolvedValue(true)
    const channelRow = {
      name: 'preview',
      version_info: { id: 101, name: '1.0.0' },
      rollout_version_info: { id: 102, name: '1.1.0' },
    }
    state.fetchCliChannels
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
    state.deleteAppVersion
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(deleteError)
    mockRestore()

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: true,
      successIfNotFound: false,
    }, true)).rejects.toThrow(/Delete failed.*failed to restore soft-deleted bundle\(s\).*1\.0\.0/)
    expect(state.setBundlesDeleted).toHaveBeenCalledWith(expect.anything(), 'com.example.app', ['1.0.0'], false)
    expect(state.delChannel).not.toHaveBeenCalled()
  })

  it('restores all soft-deleted bundles once when delChannel rejects', async () => {
    const rejectError = new Error('Invalid API host')
    state.hasCliPermission.mockResolvedValue(true)
    const channelRow = {
      name: 'preview',
      version_info: { id: 101, name: '1.0.0' },
      rollout_version_info: { id: 102, name: '1.1.0' },
    }
    state.fetchCliChannels
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
    state.deleteAppVersion.mockResolvedValue(undefined)
    state.delChannel.mockRejectedValueOnce(rejectError)
    state.setBundlesDeleted.mockResolvedValueOnce(['1.0.0', '1.1.0'])

    let caught: unknown
    try {
      await deleteChannelInternal('preview', 'com.example.app', {
        apikey: 'test-key',
        deleteBundle: true,
        successIfNotFound: false,
      }, true)
    }
    catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Cannot delete channel: Invalid API host')
    expect((caught as Error).cause).toBe(rejectError)
    expect(state.setBundlesDeleted).toHaveBeenCalledTimes(1)
    expect(state.setBundlesDeleted).toHaveBeenCalledWith(expect.anything(), 'com.example.app', ['1.0.0', '1.1.0'], false)
  })

  it('surfaces incomplete rollback and cause when delChannel rejects and restore is partial', async () => {
    const rejectError = new Error('Invalid API host')
    state.hasCliPermission.mockResolvedValue(true)
    const channelRow = {
      name: 'preview',
      version_info: { id: 101, name: '1.0.0' },
      rollout_version_info: { id: 102, name: '1.1.0' },
    }
    state.fetchCliChannels
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
      .mockResolvedValueOnce([channelRow])
    state.deleteAppVersion.mockResolvedValue(undefined)
    state.delChannel.mockRejectedValueOnce(rejectError)
    state.setBundlesDeleted.mockResolvedValueOnce(['1.0.0'])

    let caught: unknown
    try {
      await deleteChannelInternal('preview', 'com.example.app', {
        apikey: 'test-key',
        deleteBundle: true,
        successIfNotFound: false,
      }, true)
    }
    catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toMatch(/Cannot delete channel: Invalid API host.*failed to restore soft-deleted bundle\(s\): 1\.1\.0/)
    expect((caught as Error).cause).toBe(rejectError)
    expect(state.setBundlesDeleted).toHaveBeenCalledTimes(1)
    expect(state.setBundlesDeleted).toHaveBeenCalledWith(expect.anything(), 'com.example.app', ['1.0.0', '1.1.0'], false)
  })

  it('aborts without deleting the channel when findVersionsLinkedToChannel fails with HTTP 402', async () => {
    const billingError = Object.assign(new Error('Payment required'), { status: 402 })
    state.hasCliPermission.mockResolvedValue(true)
    state.fetchCliChannels
      .mockResolvedValueOnce([{ name: 'preview', version_info: { id: 101, name: '1.0.0' }, rollout_version_info: null }])
      .mockRejectedValueOnce(billingError)

    await expect(deleteChannelInternal('preview', 'com.example.app', {
      apikey: 'test-key',
      deleteBundle: true,
      successIfNotFound: false,
    }, true)).rejects.toBe(billingError)
    expect(state.deleteAppVersion).not.toHaveBeenCalled()
    expect(state.delChannel).not.toHaveBeenCalled()
  })
})
