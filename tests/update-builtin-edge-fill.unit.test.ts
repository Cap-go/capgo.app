import { Hono } from 'hono/tiny'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getAppOwnerPostgresMock = vi.fn()
const requestInfosPostgresMock = vi.fn()
const getBundleUrlMock = vi.fn()
const servingPolicyMock = vi.fn()
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingPolicy.ts', async (original) => ({
  ...await original<typeof import('../supabase/functions/_backend/plugin_runtime/utils/servingPolicy.ts')>(),
  requestServingPolicy: servingPolicyMock,
}))
const sendStatsAndDeviceMock = vi.fn(() => Promise.resolve())
const getOverriddenDeviceIdsPgMock = vi.fn(async (): Promise<string[] | null> => [])

;(globalThis as any).EdgeRuntime = undefined

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/appStatus.ts', () => ({
  getAppStatus: vi.fn(() => Promise.resolve({ status: null, allow_device_custom_id: true })),
  setAppStatus: vi.fn(() => Promise.resolve()),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/channelSelfStore.ts', () => ({
  getChannelSelfOverride: vi.fn(() => Promise.resolve(null)),
  isChannelSelfStoreEnabled: vi.fn(() => false),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/downloadUrl.ts', () => ({
  getBundleUrl: getBundleUrlMock,
  getManifestUrl: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/notifications.ts', () => ({
  sendNotifOrgCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembersCached: vi.fn(() => Promise.resolve()),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: vi.fn(() => Promise.resolve()),
  getAppOwnerPostgres: getAppOwnerPostgresMock,
  getDrizzleClient: vi.fn(() => ({})),
  getOverriddenDeviceIdsPg: getOverriddenDeviceIdsPgMock,
  getPgClient: vi.fn(() => Promise.resolve({ client: 'pg' })),
  requestInfosChannelDevicePostgres: vi.fn(() => Promise.resolve(null)),
  requestInfosChannelPostgres: vi.fn(() => Promise.resolve(null)),
  requestInfosPostgres: requestInfosPostgresMock,
  setReplicationLagHeader: vi.fn(() => Promise.resolve()),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/s3.ts', () => ({
  s3: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/plugin_stats.ts', () => ({
  createStatsBandwidth: vi.fn(() => Promise.resolve()),
  createStatsMau: vi.fn(() => Promise.resolve()),
  createStatsVersion: vi.fn(() => Promise.resolve()),
  onPremStats: vi.fn(() => Promise.resolve(new Response('{}'))),
  sendStatsAndDevice: sendStatsAndDeviceMock,
}))

function baseChannel(versionOverrides: Record<string, unknown> = {}, channelOverrides: Record<string, unknown> = {}) {
  return {
    channels: {
      id: 99,
      name: 'production',
      public: true,
      allow_device_self_set: true,
      allow_dev: true,
      allow_prod: true,
      allow_emulator: true,
      allow_device: true,
      ios: true,
      android: true,
      electron: true,
      disable_auto_update: 'none',
      disable_auto_update_under_native: false,
      update_package: 'zip',
      paused_at: null,
      ...channelOverrides,
    },
    version: {
      id: 12345,
      name: '2.0.0',
      min_update_version: null,
      session_key: null,
      storage_provider: 'r2',
      checksum: null,
      r2_path: 'orgs/org-1/apps/com.test.app/2.0.0.zip',
      link: null,
      comment: null,
      deleted: false,
      deleted_at: null,
      external_url: null,
      manifest_count: 0,
      key_id: null,
      ...versionOverrides,
    },
    manifestEntries: [],
  }
}

function resetUpdateMocks() {
  vi.clearAllMocks()
  servingPolicyMock.mockReturnValue(undefined)
  getBundleUrlMock.mockResolvedValue('https://signed.example/bundle.zip')
  getAppOwnerPostgresMock.mockResolvedValue({
    allow_device_custom_id: true,
    channel_device_count: 0,
    expose_metadata: false,
    manifest_bundle_count: 1,
    owner_org: 'org-1',
    orgs: { management_email: 'owner@example.com' },
    plan_valid: true,
  })
}

const STORE_BINARY = {
  app_id: 'com.test.app',
  device_id: '11111111-1111-4111-8111-111111111111',
  platform: 'ios',
  version_build: '1.0.0',
  version_name: '1.0.0',
  version_os: '17.0',
  plugin_version: '7.34.0',
  defaultChannel: '',
  is_emulator: false,
  is_prod: true,
}

async function runUpdate(body: Record<string, unknown> = STORE_BINARY, env: Record<string, string> = {}) {
  const { updateWithPG } = await import('../supabase/functions/_backend/plugin_runtime/utils/update.ts')
  const app = new Hono()
  app.get('/', c => updateWithPG(c, body as any, {} as any))
  // Outside workerd, getEnv reads process.env: edge answers on, with a purge target.
  vi.stubEnv('SNIPPET_EDGE_ANSWER', env.SNIPPET_EDGE_ANSWER ?? 'on')
  vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
  try {
    return await app.fetch(new Request('http://localhost/'), {}, { waitUntil: () => {} } as any)
  }
  finally {
    vi.unstubAllEnvs()
  }
}

function edgeFill(res: Response) {
  const value = res.headers.get('X-Capgo-Edge-Fill')
  return value ? JSON.parse(decodeURIComponent(value)) : null
}

/** The channel serves the store binary (internal `builtin` bundle). */
function builtinChannel(channelOverrides: Record<string, unknown> = {}) {
  return baseChannel({ id: 1, name: 'builtin', r2_path: null }, channelOverrides)
}

describe('/updates already on builtin teaches the snippet', () => {
  beforeEach(resetUpdateMocks)

  it('sends a v5 fill with the channel switches the device passed', async () => {
    requestInfosPostgresMock.mockResolvedValue({ channelData: builtinChannel({ allow_dev: false, allow_emulator: false }), channelOverride: undefined })
    const res = await runUpdate()
    expect((await res.json() as { error?: string }).error).toBe('already_on_builtin')
    expect(edgeFill(res)).toMatchObject({ v: 5, e: 'updates', n: 'builtin', k: null, b: { prod: true, dev: false, device: true, emulator: false } })
    // updateWithPG writes no device state for this answer; the replay matches it.
    expect(sendStatsAndDeviceMock).not.toHaveBeenCalled()
  })

  it('lists the overridden devices of an app with a few overrides, never teaching from an overridden device', async () => {
    const owner = (channelDeviceCount: number) => ({
      allow_device_custom_id: true,
      channel_device_count: channelDeviceCount,
      expose_metadata: false,
      manifest_bundle_count: 1,
      owner_org: 'org-1',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    const { snippetDeviceHash } = await import('../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts')
    getAppOwnerPostgresMock.mockResolvedValueOnce(owner(2))
    getOverriddenDeviceIdsPgMock.mockResolvedValueOnce(['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'])
    requestInfosPostgresMock.mockResolvedValue({ channelData: builtinChannel(), channelOverride: undefined })
    const listed = await runUpdate()
    expect((await listed.json() as { error?: string }).error).toBe('already_on_builtin')
    expect(edgeFill(listed)).toMatchObject({
      v: 6,
      ttl: 60,
      n: 'builtin',
      xd: [snippetDeviceHash('com.test.app', '22222222-2222-4222-8222-222222222222'), snippetDeviceHash('com.test.app', '33333333-3333-4333-8333-333333333333')],
    })

    // Too many overrides to list, or a list the worker cannot read: no fill.
    getAppOwnerPostgresMock.mockResolvedValueOnce(owner(65))
    const many = await runUpdate()
    expect((await many.json() as { error?: string }).error).toBe('already_on_builtin')
    expect(edgeFill(many)).toBeNull()
    getAppOwnerPostgresMock.mockResolvedValueOnce(owner(2))
    getOverriddenDeviceIdsPgMock.mockResolvedValueOnce(null)
    const unlisted = await runUpdate()
    expect(edgeFill(unlisted)).toBeNull()

    // Snippet answers off: the override list is not even read.
    getAppOwnerPostgresMock.mockResolvedValueOnce(owner(2))
    getOverriddenDeviceIdsPgMock.mockClear()
    const off = await runUpdate(STORE_BINARY, { SNIPPET_EDGE_ANSWER: 'off' })
    expect(edgeFill(off)).toBeNull()
    expect(getOverriddenDeviceIdsPgMock).not.toHaveBeenCalled()

    // A device with its own override answers from its channel and teaches nothing.
    getAppOwnerPostgresMock.mockResolvedValueOnce(owner(2))
    requestInfosPostgresMock.mockResolvedValue({ channelData: builtinChannel(), channelOverride: builtinChannel() })
    const overridden = await runUpdate()
    expect(edgeFill(overridden)).toBeNull()
  })

  it('teaches nothing when the answer may differ per device', async () => {
    // A device on an OTA bundle gets the revert to builtin: never an edge answer.
    requestInfosPostgresMock.mockResolvedValue({ channelData: builtinChannel(), channelOverride: undefined })
    const reverted = await runUpdate({ ...STORE_BINARY, version_name: '0.9.0' })
    expect((await reverted.json() as { version?: string }).version).toBe('builtin')
    expect(edgeFill(reverted)).toBeNull()
  })
})

describe('/updates auto-update strategy blocks teach the snippet', () => {
  beforeEach(resetUpdateMocks)

  /** Device on an OTA bundle of an older store build than the channel's bundle requires. */
  const OLD_NATIVE = { ...STORE_BINARY, version_build: '1.0.0', version_name: '1.5.0' }
  const metadataChannel = (versionOverrides: Record<string, unknown> = {}) => baseChannel({ min_update_version: '2.0.0', ...versionOverrides }, { disable_auto_update: 'version_number' })

  it('sends a v7 fill keyed on the native version, plugin version and store-binary state', async () => {
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: undefined })
    const res = await runUpdate(OLD_NATIVE)
    expect(await res.json()).toMatchObject({ error: 'disable_auto_update_to_metadata', version: '2.0.0', old: '1.0.0' })
    expect(edgeFill(res)).toMatchObject({ v: 7, e: 'updates', n: '2.0.0', k: null, bl: { a: 'disableAutoUpdateMetadata', vb: '1.0.0', pv: '7.34.0', ob: false } })
    expect(sendStatsAndDeviceMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), [{ action: 'disableAutoUpdateMetadata', versionName: '2.0.0' }])

    // On its store binary (plugin_parser turned `builtin` into version_build).
    const storeBinary = await runUpdate({ ...OLD_NATIVE, version_name: '1.0.0' })
    expect(edgeFill(storeBinary)).toMatchObject({ v: 7, bl: { ob: true } })

    // The other version strategies the snippet may repeat.
    requestInfosPostgresMock.mockResolvedValue({ channelData: baseChannel({}, { disable_auto_update: 'major' }), channelOverride: undefined })
    const major = await runUpdate(OLD_NATIVE)
    expect(await major.json()).toMatchObject({ error: 'disable_auto_update_to_major' })
    expect(edgeFill(major)).toMatchObject({ v: 7, bl: { a: 'disableAutoUpdateToMajor' } })
  })

  it('flags the up-to-date answer of a channel with a strategy, so the snippet looks for blocks', async () => {
    const onBundle = { ...STORE_BINARY, version_name: '2.0.0' }
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: undefined })
    const flagged = await runUpdate(onBundle)
    expect(await flagged.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(edgeFill(flagged)).toMatchObject({ v: 2, e: 'updates', n: '2.0.0', sb: true })
    // The block itself never carries the flag.
    expect(edgeFill(await runUpdate(OLD_NATIVE))).not.toHaveProperty('sb')

    requestInfosPostgresMock.mockResolvedValue({ channelData: baseChannel(), channelOverride: undefined })
    const plain = await runUpdate(onBundle)
    expect(await plain.json()).toMatchObject({ error: 'no_new_version_available' })
    expect(edgeFill(plain)).toMatchObject({ v: 2, n: '2.0.0' })
    expect(edgeFill(plain)).not.toHaveProperty('sb')
  })

  it('lists the overridden devices of an app with a few overrides', async () => {
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 1,
      expose_metadata: false,
      manifest_bundle_count: 1,
      owner_org: 'org-1',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
    })
    getOverriddenDeviceIdsPgMock.mockResolvedValueOnce(['22222222-2222-4222-8222-222222222222'])
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: undefined })
    const res = await runUpdate(OLD_NATIVE)
    expect(edgeFill(res)).toMatchObject({ v: 7, ttl: 60, xd: [expect.stringMatching(/^[0-9a-f]{8}$/)] })
  })

  it('teaches nothing when the answer may differ per device', async () => {
    // A paused rollout version sends that version_name down the rollout path.
    getAppOwnerPostgresMock.mockResolvedValueOnce({
      allow_device_custom_id: true,
      channel_device_count: 0,
      expose_metadata: false,
      manifest_bundle_count: 1,
      owner_org: 'org-1',
      orgs: { management_email: 'owner@example.com' },
      plan_valid: true,
      rollout_paused_version_names: ['1.4.0'],
    })
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: undefined })
    const paused = await runUpdate(OLD_NATIVE)
    expect(await paused.json()).toMatchObject({ error: 'disable_auto_update_to_metadata' })
    expect(edgeFill(paused)).toBeNull()

    // The device's own override.
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: metadataChannel() })
    expect(edgeFill(await runUpdate(OLD_NATIVE))).toBeNull()

    // Snippet answers off.
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel(), channelOverride: undefined })
    expect(edgeFill(await runUpdate(OLD_NATIVE, { SNIPPET_EDGE_ANSWER: 'off' }))).toBeNull()

    // A misconfigured channel or a downgrade under native: not a version-keyed block.
    requestInfosPostgresMock.mockResolvedValue({ channelData: metadataChannel({ min_update_version: null }), channelOverride: undefined })
    const misconfigured = await runUpdate(OLD_NATIVE)
    expect(await misconfigured.json()).toMatchObject({ error: 'misconfigured_channel' })
    expect(edgeFill(misconfigured)).toBeNull()
    requestInfosPostgresMock.mockResolvedValue({ channelData: baseChannel({ name: '0.5.0' }, { disable_auto_update_under_native: true }), channelOverride: undefined })
    const underNative = await runUpdate(OLD_NATIVE)
    expect(await underNative.json()).toMatchObject({ error: 'disable_auto_update_under_native' })
    expect(edgeFill(underNative)).toBeNull()
  })
})
