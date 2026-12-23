import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../backend/functions/_backend/plugin_runtime/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(error => error),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: vi.fn(() => Promise.resolve()),
  }
})

function createContext(env: Record<string, any>) {
  return {
    env,
    get: (key: string) => (key === 'requestId' ? 'request-id' : undefined),
    header: vi.fn(),
    json: (body: unknown, status?: number) => new Response(JSON.stringify(body), { status }),
    req: {
      raw: {
        cf: {},
        headers: new Headers(),
      },
      url: 'http://localhost/test',
    },
    res: {
      headers: new Headers(),
    },
  } as any
}

const device = {
  app_id: 'com.example.app',
  device_id: 'device-1',
  version_name: '1.0.0',
  platform: 'android',
  plugin_version: '8.0.0',
} as any

function mockRandomUint32(value: number) {
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((array: Uint32Array) => {
    array[0] = value
    return array
  }) as typeof crypto.getRandomValues)
}

afterEach(async () => {
  const { resetAnalyticsWriteDedupForTests } = await import('../backend/functions/_backend/plugin_runtime/utils/analyticsWriteDedup.ts')
  resetAnalyticsWriteDedupForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('analytics engine write volume', () => {
  it.each(['download_10', 'download_50', 'download_90'])('drops %s progress from APP_LOG', async (action) => {
    const { createStatsLogs } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const writeDataPoint = vi.fn()
    await createStatsLogs(createContext({ APP_LOG: { writeDataPoint } }), 'com.example.app', 'device-1', action as any, '1.0.0')
    expect(writeDataPoint).not.toHaveBeenCalled()
  })

  it('retains every milestone for a sampled attempt and independently samples retries', async () => {
    const { createStatsLogs } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const writeDataPoint = vi.fn()
    const context = createContext({ APP_LOG: { writeDataPoint } })
    for (const attempt of ['1469', '1470']) {
      for (const action of ['download_10', 'download_50', 'download_90'] as const)
        await createStatsLogs(context, 'com.example.app', 'device-1', action, '1.0.0', { attempt_id: attempt })
    }
    expect(writeDataPoint.mock.calls.map(([point]) => point.blobs[1])).toEqual(['download_10', 'download_50', 'download_90'])
    expect(writeDataPoint.mock.calls.map(([point]) => point.doubles)).toEqual([[0, 1000], [0, 1000], [0, 1000]])
    expect(writeDataPoint.mock.calls.every(([point]) => JSON.parse(point.blobs[3]).attempt_id === '1469')).toBe(true)
  })

  it.each(['download_complete', 'download_fail', 'get', 'set'])('keeps %s in APP_LOG', async (action) => {
    const { createStatsLogs } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const writeDataPoint = vi.fn()
    await createStatsLogs(createContext({ APP_LOG: { writeDataPoint } }), 'com.example.app', 'device-1', action as any, '1.0.0')
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
  })

  it('drops heartbeat logs and keeps nested device cohorts for 1-in-5, 1-in-10, 1-in-20, and 1-in-50 sampled actions', async () => {
    const {
      APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
      APP_LOG_TELEMETRY_SAMPLE_RATE,
      APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
      APP_LOG_VOLUME_SAMPLE_RATE,
      appLogDeviceKept,
      trackLogsCF,
    } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const writeDataPoint = vi.fn()
    const c = createContext({ APP_LOG: { writeDataPoint } })
    let kept50 = ''
    let kept20Only = ''
    let kept10Only = ''
    let kept5Only = ''
    let skipped = ''
    for (let i = 0; i < 1200 && (!kept50 || !kept20Only || !kept10Only || !kept5Only || !skipped); i++) {
      const id = `device-${i}`
      const in5 = appLogDeviceKept(id, APP_LOG_VOLUME_SAMPLE_RATE)
      const in10 = appLogDeviceKept(id, APP_LOG_TELEMETRY_SAMPLE_RATE)
      const in20 = appLogDeviceKept(id, APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
      const in50 = appLogDeviceKept(id, APP_LOG_ULTRA_VOLUME_SAMPLE_RATE)
      // Nested cohort invariant: 1-in-50 ⊂ 1-in-20 ⊂ 1-in-10 ⊂ 1-in-5.
      if (in50)
        expect(in20).toBe(true)
      if (in20)
        expect(in10).toBe(true)
      if (in10)
        expect(in5).toBe(true)
      if (in50)
        kept50 = kept50 || id
      else if (in20)
        kept20Only = kept20Only || id
      else if (in10)
        kept10Only = kept10Only || id
      else if (in5)
        kept5Only = kept5Only || id
      else
        skipped = skipped || id
    }
    expect(kept50).not.toBe('')
    expect(kept20Only).not.toBe('')
    expect(kept10Only).not.toBe('')
    expect(kept5Only).not.toBe('')
    expect(skipped).not.toBe('')

    for (const action of ['noNew', 'app_moved_to_foreground', 'getChannel', 'uninstall'] as const)
      await trackLogsCF(c, 'com.example.app', kept50, action, '1.0.0')
    expect(writeDataPoint).not.toHaveBeenCalled()

    // Skipped device drops 1-in-5, 1-in-10, 1-in-20, and 1-in-50 sampled actions.
    for (const action of ['app_launch_ready', 'webview_unclean_restart', 'webview_resource_error', 'app_killed_low_memory', 'delete', 'set_next', 'setChannel', 'webview_page_loaded', 'disableAutoUpdateMetadata'] as const)
      await trackLogsCF(c, 'com.example.app', skipped, action, '1.0.0', { duration_ms: '15' })
    expect(writeDataPoint).not.toHaveBeenCalled()

    // 1-in-5-only device keeps 1-in-5 actions (double2 = 5) and drops 1-in-10 / 1-in-20 / 1-in-50 actions.
    await trackLogsCF(c, 'com.example.app', kept5Only, 'app_killed_low_memory', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept5Only, 'webview_javascript_error', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept5Only, 'delete', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept5Only, 'set_next', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept5Only, 'setChannel', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept5Only, 'app_launch_ready', '1.0.0', { duration_ms: '250' })
    await trackLogsCF(c, 'com.example.app', kept5Only, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
    await trackLogsCF(c, 'com.example.app', kept5Only, 'disableAutoUpdateMetadata', '1.0.0')
    expect(writeDataPoint).toHaveBeenCalledTimes(4)
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept5Only, 'app_killed_low_memory']),
      doubles: [0, APP_LOG_VOLUME_SAMPLE_RATE],
    }))
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept5Only, 'set_next']),
      doubles: [0, APP_LOG_VOLUME_SAMPLE_RATE],
    }))

    // 1-in-10-only device keeps 1-in-10 actions (double2 = 10) and drops 1-in-20 / 1-in-50 actions.
    writeDataPoint.mockClear()
    await trackLogsCF(c, 'com.example.app', kept10Only, 'setChannel', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept10Only, 'disableAutoUpdateMetadata', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept10Only, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept10Only, 'setChannel']),
      doubles: [0, APP_LOG_TELEMETRY_SAMPLE_RATE],
    }))

    // 1-in-20-only device keeps 1-in-20 actions (double2 = 20) and drops 1-in-50 actions.
    writeDataPoint.mockClear()
    await trackLogsCF(c, 'com.example.app', kept20Only, 'disableAutoUpdateMetadata', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept20Only, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept20Only, 'disableAutoUpdateMetadata']),
      doubles: [0, APP_LOG_HIGH_VOLUME_SAMPLE_RATE],
    }))

    // 1-in-50 device keeps 1-in-50 ultra-volume actions with double2 = 50.
    writeDataPoint.mockClear()
    await trackLogsCF(c, 'com.example.app', kept50, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
    await trackLogsCF(c, 'com.example.app', kept50, 'disableAutoUpdateMetadata', '1.0.0')
    await trackLogsCF(c, 'com.example.app', kept50, 'app_launch_ready', '1.0.0', { duration_ms: '250' })
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      doubles: [15, APP_LOG_ULTRA_VOLUME_SAMPLE_RATE],
    }))
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept50, 'disableAutoUpdateMetadata']),
      doubles: [0, APP_LOG_HIGH_VOLUME_SAMPLE_RATE],
    }))
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: expect.arrayContaining([kept50, 'app_launch_ready']),
      doubles: [250, APP_LOG_ULTRA_VOLUME_SAMPLE_RATE],
    }))
  })

  it('keeps crashes, installs, checks, and update failures out of the volume sample', async () => {
    const { appLogDeviceKept, trackLogsCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const writeDataPoint = vi.fn()
    const c = createContext({ APP_LOG: { writeDataPoint } })
    let skipped = 'device-0'
    for (let i = 0; i < 200; i++) {
      if (!appLogDeviceKept(`device-${i}`)) {
        skipped = `device-${i}`
        break
      }
    }
    const unsampledActions = ['set', 'get', 'download_0', 'download_complete', 'download_fail', 'update_fail', 'app_crash', 'app_crash_native', 'app_anr', 'app_launch_timeout'] as const
    for (const action of unsampledActions)
      await trackLogsCF(c, 'com.example.app', skipped, action, '1.0.0')
    expect(writeDataPoint).toHaveBeenCalledTimes(unsampledActions.length)
    for (const [point] of writeDataPoint.mock.calls)
      expect(point.doubles).toBeUndefined()
  })

  it('rate-limits download_manifest_file_fail bursts to 3 files per device/version per 5-minute window', async () => {
    const { trackLogsCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const writeDataPoint = vi.fn()
    const c = createContext({ APP_LOG: { writeDataPoint } })

    for (const file of ['main.js', 'vendor.js', 'styles.css', 'chunk-4.js', 'chunk-5.js'])
      await trackLogsCF(c, 'com.example.app', 'device-burst', 'download_manifest_file_fail', `1.2.0:${file}`)
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
    expect(writeDataPoint.mock.calls.map(([point]) => point.blobs[2])).toEqual([
      '1.2.0:main.js',
      '1.2.0:vendor.js',
      '1.2.0:styles.css',
    ])

    // Different bundle version on the same device still gets its own 3-file diagnostic budget.
    await trackLogsCF(c, 'com.example.app', 'device-burst', 'download_manifest_file_fail', '1.3.0:main.js')
    expect(writeDataPoint).toHaveBeenCalledTimes(4)
  })

  it('uses the same app_log volume sample on the plugin and API paths', async () => {
    const plugin = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const api = await import('../backend/functions/_backend/utils/cloudflare.ts')
    const { resetAnalyticsWriteDedupForTests } = await import('../backend/functions/_backend/plugin_runtime/utils/analyticsWriteDedup.ts')
    expect(plugin.APP_LOG_VOLUME_SAMPLE_RATE).toBe(api.APP_LOG_VOLUME_SAMPLE_RATE)
    expect(plugin.APP_LOG_TELEMETRY_SAMPLE_RATE).toBe(api.APP_LOG_TELEMETRY_SAMPLE_RATE)
    expect(plugin.APP_LOG_HIGH_VOLUME_SAMPLE_RATE).toBe(api.APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
    expect(plugin.APP_LOG_ULTRA_VOLUME_SAMPLE_RATE).toBe(api.APP_LOG_ULTRA_VOLUME_SAMPLE_RATE)
    expect(plugin.APP_LOG_ACTION_SAMPLE_RATES).toEqual(api.APP_LOG_ACTION_SAMPLE_RATES)
    expect([...plugin.APP_LOG_DROPPED_ACTIONS]).toEqual([...api.APP_LOG_DROPPED_ACTIONS])
    expect([...plugin.APP_LOG_VOLUME_SAMPLED_ACTIONS]).toEqual([...api.APP_LOG_VOLUME_SAMPLED_ACTIONS])

    let kept = ''
    let skipped = ''
    for (let i = 0; i < 400 && (!kept || !skipped); i++) {
      const id = `parity-device-${i}`
      if (plugin.appLogDeviceKept(id, plugin.APP_LOG_TELEMETRY_SAMPLE_RATE) !== api.appLogDeviceKept(id, api.APP_LOG_TELEMETRY_SAMPLE_RATE))
        throw new Error(`sample decision diverged for ${id}`)
      if (plugin.appLogDeviceKept(id, plugin.APP_LOG_TELEMETRY_SAMPLE_RATE))
        kept = kept || id
      else if (!plugin.appLogDeviceKept(id, plugin.APP_LOG_VOLUME_SAMPLE_RATE))
        skipped = skipped || id
    }

    async function written(track: typeof plugin.trackLogsCF) {
      resetAnalyticsWriteDedupForTests()
      const writeDataPoint = vi.fn()
      const c = createContext({ APP_LOG: { writeDataPoint } })
      await track(c, 'com.example.app', kept, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
      await track(c, 'com.example.app', skipped, 'webview_page_loaded', '1.0.0', { duration_ms: '15' })
      await track(c, 'com.example.app', kept, 'app_launch_ready', '1.0.0', { duration_ms: '400' })
      await track(c, 'com.example.app', skipped, 'app_launch_ready', '1.0.0', { duration_ms: '400' })
      await track(c, 'com.example.app', kept, 'noNew', '1.0.0')
      await track(c, 'com.example.app', skipped, 'app_crash', '1.0.0')
      for (const file of ['a.js', 'b.js', 'c.js', 'd.js'])
        await track(c, 'com.example.app', skipped, 'download_manifest_file_fail', `1.0.0:${file}`)
      return writeDataPoint.mock.calls.map(([point]) => point)
    }

    expect(await written(plugin.trackLogsCF)).toEqual(await written(api.trackLogsCF))
  })

  it('scales population totals and aggregates cohort device counts per device before combining', async () => {
    const { readStatsInsightsCF } = await import('../backend/functions/_backend/utils/cloudflare.ts')
    const { lintAnalyticsEngineSql } = await import('../backend/functions/_backend/utils/analyticsEngineSqlLint.ts')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = String(init?.body ?? '')
      if (body.includes('sum(device_weight) AS device_count') && !body.includes('GROUP BY action'))
        return new Response(JSON.stringify({ meta: [{ name: 'device_count', type: 'Float64' }], data: [{ device_count: 200_000 }] }))
      if (body.includes('GROUP BY action, device_id') && body.includes('sum(device_weight) AS device_count'))
        return new Response(JSON.stringify({ meta: [{ name: 'action', type: 'String' }, { name: 'device_count', type: 'Float64' }], data: [{ action: 'webview_page_loaded', device_count: 150_000 }] }))
      if (body.includes('COUNT(DISTINCT blob2) AS action_count'))
        return new Response(JSON.stringify({ meta: [{ name: 'total', type: 'Float64' }, { name: 'action_count', type: 'UInt64' }], data: [{ total: 500_000, action_count: 1 }] }))
      if (body.includes('COUNT(DISTINCT blob3) AS version_count'))
        return new Response(JSON.stringify({ meta: [{ name: 'action', type: 'String' }, { name: 'total', type: 'Float64' }, { name: 'version_count', type: 'UInt64' }], data: [{ action: 'webview_page_loaded', total: 500_000, version_count: 1 }] }))
      return new Response(JSON.stringify({ meta: [], data: [] }))
    })
    const c = createContext({ CF_ACCOUNT_ANALYTICS_ID: 'account', CF_ANALYTICS_TOKEN: 'token', APP_LOG: {} })
    const result = await readStatsInsightsCF(c, { app_id: 'com.example.app', start_date: '2026-11-01', end_date: '2026-11-02' })
    const bodies = fetchMock.mock.calls.map(([, init]) => String(init?.body))
    for (const body of bodies)
      expect(lintAnalyticsEngineSql(body)).toEqual([])

    const deviceQuery = bodies.find(body => body.includes('sum(_sample_interval) AS total'))
    const summaryDevicesQuery = bodies.find(body => body.includes('sum(device_weight) AS device_count') && !body.includes('GROUP BY action'))
    const actionDevicesQuery = bodies.find(body => body.includes('GROUP BY action, device_id') && body.includes('sum(device_weight) AS device_count'))
    const versionsQuery = bodies.find(body => body.includes('GROUP BY action, version_name, device_id'))
    expect(deviceQuery).toContain('sum(_sample_interval) AS total')
    expect(deviceQuery).not.toContain('double2')
    expect(summaryDevicesQuery).toContain('min(if(double2 > 1, double2, 1.0)) AS device_weight')
    expect(actionDevicesQuery).toContain('min(if(double2 > 1, double2, 1.0)) AS device_weight')
    expect(versionsQuery).toContain('min(if(double2 > 1, double2, 1.0)) AS device_weight')
    expect(result.summary.device_count).toBe(200_000)
    expect(result.actions[0]?.device_count).toBe(150_000)
  })

  it('samples APP_LOG_EXTERNAL and stores the sample rate in double2', async () => {
    const { APP_LOG_EXTERNAL_SAMPLE_RATE, trackLogsCFExternal } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const writeDataPoint = vi.fn()
    const c = createContext({ APP_LOG_EXTERNAL: { writeDataPoint } })
    const threshold = Math.floor(0x100000000 / APP_LOG_EXTERNAL_SAMPLE_RATE)

    mockRandomUint32(threshold)
    await trackLogsCFExternal(c, 'com.example.app', 'device-1', 'get', '1.0.0')
    expect(writeDataPoint).not.toHaveBeenCalled()

    mockRandomUint32(threshold - 1)
    await trackLogsCFExternal(c, 'com.example.app', 'device-1', 'get', '1.0.0')
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      doubles: [0, APP_LOG_EXTERNAL_SAMPLE_RATE],
      indexes: ['com.example.app'],
    }))
  })

  it('logs both /updates (get) and /stats (stats) from on-prem apps to APP_LOG_EXTERNAL', async () => {
    const { onPremStats } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    mockRandomUint32(0)
    const writeDataPoint = vi.fn()
    const c = createContext({ APP_LOG_EXTERNAL: { writeDataPoint } })

    await onPremStats(c, 'com.example.app', 'app_moved_to_foreground', device)
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
    expect(writeDataPoint.mock.calls[0][0].blobs[1]).toBe('stats')
    expect(writeDataPoint.mock.calls[0][0].indexes).toEqual(['com.example.app'])

    await onPremStats(c, 'com.example.app', 'get', device)
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
    expect(writeDataPoint.mock.calls[1][0].blobs[1]).toBe('get')
    expect(writeDataPoint.mock.calls[1][0].indexes).toEqual(['com.example.app'])
  })

  it('omits APP_LOG dimension blobs when device data collection flags are off', async () => {
    const { sendStatsAndDevice } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const { DEFAULT_DEVICE_DATA_COLLECTION } = await import('../backend/functions/_backend/plugin_runtime/utils/deviceDataCollection.ts')
    const writeDataPoint = vi.fn()
    const collection = {
      ...DEFAULT_DEVICE_DATA_COLLECTION,
      country: false,
      platform: false,
      plugin_version: false,
    }
    await sendStatsAndDevice(
      createContext({ APP_LOG: { writeDataPoint } }),
      {
        app_id: 'com.example.app',
        device_id: 'device-1',
        version_name: '1.0.0',
        platform: 'ios',
        plugin_version: '8.0.0',
        os_version: '18.0',
        version_build: '2.0.0',
        custom_id: '',
        is_prod: true,
        is_emulator: false,
        install_source: 'app_store',
        country_code: 'US',
      } as any,
      [{ action: 'set' }],
      true,
      collection,
    )
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: ['device-1', 'set', '1.0.0', '', '', '', '', '', ''],
    }))
  })

  it('flags a failure log that was not counted as a version fail in blob10', async () => {
    const { sendStatsAndDevice } = await import('../backend/functions/_backend/plugin_runtime/utils/plugin_stats.ts')
    const { DEFAULT_DEVICE_DATA_COLLECTION } = await import('../backend/functions/_backend/plugin_runtime/utils/deviceDataCollection.ts')
    const writeDataPoint = vi.fn()
    await sendStatsAndDevice(
      createContext({ APP_LOG: { writeDataPoint } }),
      {
        app_id: 'com.example.app',
        device_id: 'device-1',
        version_name: '1.0.0',
        platform: 'ios',
        plugin_version: '8.51.16',
        os_version: '18.0',
        version_build: '2.0.0',
        custom_id: '',
        is_prod: true,
        is_emulator: false,
        install_source: 'app_store',
        country_code: 'US',
      } as any,
      [{ action: 'download_fail', uncountedFailure: true }, { action: 'update_fail' }],
      true,
      { ...DEFAULT_DEVICE_DATA_COLLECTION, country: false },
    )
    expect(writeDataPoint.mock.calls.map(([point]) => point.blobs)).toEqual([
      ['device-1', 'download_fail', '1.0.0', '', 'ios', '', '8.51.16', '', '', '1'],
      ['device-1', 'update_fail', '1.0.0', '', 'ios', '', '8.51.16', '', ''],
    ])
  })

  it('omits DEVICE_INFO blobs for disabled collection fields', async () => {
    const { trackDevicesCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const { applyDeviceDataCollectionToDevice, DEFAULT_DEVICE_DATA_COLLECTION } = await import('../backend/functions/_backend/plugin_runtime/utils/deviceDataCollection.ts')
    const writeDataPoint = vi.fn()
    const source = {
      app_id: 'com.example.app',
      device_id: 'device-1',
      version_name: '1.0.0',
      platform: 'ios',
      plugin_version: '8.0.0',
      os_version: '18.0',
      custom_id: 'cid',
      version_build: '2.0.0',
      default_channel: 'production',
      key_id: '',
      install_source: 'app_store',
      country_code: 'US',
      is_prod: true,
      is_emulator: false,
    }
    const stored = applyDeviceDataCollectionToDevice(source, {
      ...DEFAULT_DEVICE_DATA_COLLECTION,
      country: false,
      platform: false,
      os_version: false,
      plugin_version: false,
      version_build: false,
      is_emulator: false,
      is_prod: false,
      install_source: false,
    }) as typeof source

    await trackDevicesCF(createContext({ DEVICE_INFO: { writeDataPoint } }), stored as any)
    expect(writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({
      blobs: ['device-1', '1.0.0', '', '', 'cid', 'builtin', 'production', '', '', ''],
      doubles: [-1, -1, -1],
      indexes: ['com.example.app'],
    }))
  })

  it('scales the external update count by the stored sample rate', async () => {
    const { countUpdatesFromLogsExternalCF } = await import('../backend/functions/_backend/utils/cloudflare.ts')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ meta: [{ name: 'count', type: 'Float64' }], data: [{ count: 1236.7 }] })))
    const c = createContext({ CF_ACCOUNT_ANALYTICS_ID: 'account', CF_ANALYTICS_TOKEN: 'token' })

    await expect(countUpdatesFromLogsExternalCF(c)).resolves.toBe(1237)
    const body = String(fetchMock.mock.calls[0][1]?.body)
    expect(body).toContain('SUM(_sample_interval * if(double2 > 0, double2, 1.0))')
    expect(body).toContain('blob2 IN (\'get\', \'stats\')')
  })

  it('coalesces concurrent trackDeviceUsageCF calls and skips repeat writes in isolate memory', async () => {
    const { trackDeviceUsageCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const store = new Map<string, Response>()
    const match = vi.fn(async (req: Request) => {
      await new Promise(resolve => setTimeout(resolve, 35))
      return store.get(req.url)?.clone()
    })
    const put = vi.fn(async (req: Request, res: Response) => {
      await new Promise(resolve => setTimeout(resolve, 35))
      store.set(req.url, res.clone())
    })
    vi.stubGlobal('caches', { open: async () => ({ match, put, delete: vi.fn() }) })

    const writeDataPoint = vi.fn()
    const c = createContext({ DEVICE_USAGE: { writeDataPoint } })

    // 10 concurrent calls (same batch / replay chunk) collapse to 1 Cache lookup and 1 AE write.
    await Promise.all(
      Array.from({ length: 10 }, () => trackDeviceUsageCF(c, 'device-concurrent', 'com.example.app', 'org-1', 'ios', '1.0.0')),
    )
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
    expect(match).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledTimes(1)

    // Subsequent call hits isolate memory synchronously without touching Cache API or AE.
    await trackDeviceUsageCF(c, 'device-concurrent', 'com.example.app', 'org-1', 'ios', '1.0.0')
    expect(writeDataPoint).toHaveBeenCalledTimes(1)
    expect(match).toHaveBeenCalledTimes(1)

    // Different version_build still writes a distinct data point.
    await trackDeviceUsageCF(c, 'device-concurrent', 'com.example.app', 'org-1', 'ios', '2.0.0')
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
  })

  it('coalesces identical concurrent trackDevicesCF calls while preserving concurrent state changes', async () => {
    const { trackDevicesCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const store = new Map<string, Response>()
    const match = vi.fn(async (req: Request) => {
      await new Promise(resolve => setTimeout(resolve, 35))
      return store.get(req.url)?.clone()
    })
    const put = vi.fn(async (req: Request, res: Response) => {
      await new Promise(resolve => setTimeout(resolve, 35))
      store.set(req.url, res.clone())
    })
    vi.stubGlobal('caches', { open: async () => ({ match, put, delete: vi.fn() }) })

    const writeDataPoint = vi.fn()
    const c = createContext({ DEVICE_INFO: { writeDataPoint } })
    const v1 = {
      app_id: 'com.example.app',
      device_id: 'device-info-race',
      version_name: '1.0.0',
      platform: 'ios',
      plugin_version: '8.0.0',
      os_version: '18.0',
      version_build: '1.0.0',
      custom_id: '',
      default_channel: 'production',
      key_id: null,
      is_prod: true,
      is_emulator: false,
      install_source: 'app_store',
      country_code: 'US',
    } as any
    const v2 = { ...v1, version_name: '1.1.0' }

    // 8 identical v1 calls + 2 v2 calls arriving concurrently: 1 write for v1, then 1 write for v2.
    await Promise.all([
      ...Array.from({ length: 8 }, () => trackDevicesCF(c, v1)),
      trackDevicesCF(c, v2),
      trackDevicesCF(c, v2),
    ])
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
    expect(writeDataPoint.mock.calls.map(([point]) => point.blobs[1])).toEqual(['1.0.0', '1.1.0'])

    // Subsequent identical v2 call revalidates against shared Cache API (35ms > old 20ms timeout) and skips writing.
    const matchesBefore = match.mock.calls.length
    await trackDevicesCF(c, v2)
    expect(writeDataPoint).toHaveBeenCalledTimes(2)
    expect(match).toHaveBeenCalledTimes(matchesBefore + 1)

    // Cross-isolate rollback: another isolate updated shared Cache API to v2, then v1 arrives here -> must write v1!
    await trackDevicesCF(c, v1)
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
    expect(writeDataPoint.mock.calls.map(([point]) => point.blobs[1])).toEqual(['1.0.0', '1.1.0', '1.0.0'])
  })

  it('skips stale snippet edge replay writes in trackDevicesCF when replay eventTime predates cached_at', async () => {
    const { trackDevicesCF } = await import('../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts')
    const { markSnippetEdgeReplay } = await import('../backend/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts')
    const store = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: vi.fn(async (req: Request) => store.get(req.url)?.clone()),
        put: vi.fn(async (req: Request, res: Response) => { store.set(req.url, res.clone()) }),
        delete: vi.fn(),
      }),
    })

    const writeDataPoint = vi.fn()
    const liveContext = createContext({ DEVICE_INFO: { writeDataPoint } })
    const liveDevice = {
      app_id: 'com.example.app',
      device_id: 'device-replay-guard',
      version_name: '2.28.0',
      platform: 'ios',
      plugin_version: '8.0.0',
      os_version: '18.0',
      version_build: '1.0.0',
      custom_id: '',
      default_channel: 'production',
      key_id: null,
      is_prod: true,
      is_emulator: false,
      install_source: 'app_store',
      country_code: 'US',
    } as any

    // Live install writes v2.28.0 and populates colo cache with cached_at = now.
    await trackDevicesCF(liveContext, liveDevice)
    expect(writeDataPoint).toHaveBeenCalledTimes(1)

    // Delayed Logpush replay from 2 minutes earlier still carrying v2.27.0 must NOT overwrite v2.28.0.
    const replayContext = createContext({ DEVICE_INFO: { writeDataPoint } })
    markSnippetEdgeReplay(replayContext.req.raw, {
      endpoint: 'updates',
      eventTime: Date.now() - 120_000,
    })
    await trackDevicesCF(replayContext, { ...liveDevice, version_name: '2.27.0' })
    expect(writeDataPoint).toHaveBeenCalledTimes(1)

    // Chronologically ordered replays on a fresh device: 12:02 replay processed at 12:04
    // must NOT suppress a subsequent 12:03 replay carrying a newer bundle version.
    const now = Date.now()
    const replayDevice = { ...liveDevice, device_id: 'device-ordered-replays', version_name: '2.27.0' }
    const replay1Ctx = createContext({ DEVICE_INFO: { writeDataPoint } })
    markSnippetEdgeReplay(replay1Ctx.req.raw, { endpoint: 'updates', eventTime: now - 120_000 })
    await trackDevicesCF(replay1Ctx, replayDevice)
    expect(writeDataPoint).toHaveBeenCalledTimes(2)

    const replay2Ctx = createContext({ DEVICE_INFO: { writeDataPoint } })
    markSnippetEdgeReplay(replay2Ctx.req.raw, { endpoint: 'updates', eventTime: now - 60_000 })
    await trackDevicesCF(replay2Ctx, { ...replayDevice, version_name: '2.28.0' })
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
    expect(writeDataPoint.mock.calls[2][0].blobs[1]).toBe('2.28.0')

    // An out-of-order replay from before replay2 (now - 90s) is skipped.
    const staleReplayCtx = createContext({ DEVICE_INFO: { writeDataPoint } })
    markSnippetEdgeReplay(staleReplayCtx.req.raw, { endpoint: 'updates', eventTime: now - 90_000 })
    await trackDevicesCF(staleReplayCtx, { ...replayDevice, version_name: '2.27.0' })
    expect(writeDataPoint).toHaveBeenCalledTimes(3)
  })
})
