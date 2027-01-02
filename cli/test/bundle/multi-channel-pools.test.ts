import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import type { CapgoClient } from '../../src/utils'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { env } from 'node:process'
import { afterEach, describe, expect, it } from 'bun:test'
import { checkVersionNotUsedInChannel } from '../../src/api/channels'
import { disableDownloadChannels, setDefaultDownloadChannel } from '../../src/app/default-channels'
import { runWithUploadReporter } from '../../src/bundle/reporter'
import {
  checkVersionExists,
  getChannelsToAssignAfterChecksumCheck,
  preflightRequiredChannelAssignments,
  selectUniqueLinkedBundlesToDelete,
  shouldCheckZipChecksum,
  verifyCompatibilityForChannels,
  zipUploadOrder,
} from '../../src/bundle/upload'
import { runMigrateAppflow } from '../../src/migrate/appflow'
import { sendUpdateNotificationsForChannels } from '../../src/notifications/send-update'
import { setVersionManifest } from '../../src/utils'

const tempDirs: string[] = []

function makeTempDir(prefix = 'capgo-multi-channel-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function silentReporter(): UploadReporter {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    intro: () => {},
    outro: () => {},
    spinner: () => ({
      start: () => {},
      message: () => {},
      stop: () => {},
      error: () => {},
    }),
  }
}

async function withFetch<T>(fake: typeof fetch, run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch
  const originalDisableTelemetry = env.CAPGO_DISABLE_TELEMETRY
  env.CAPGO_DISABLE_TELEMETRY = '1'
  globalThis.fetch = fake
  try {
    return await run()
  }
  finally {
    globalThis.fetch = originalFetch
    if (originalDisableTelemetry === undefined)
      delete env.CAPGO_DISABLE_TELEMETRY
    else
      env.CAPGO_DISABLE_TELEMETRY = originalDisableTelemetry
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('multi-channel upload pools', () => {
  it('memoizes getLocalDependencies once across channels, bounds concurrency to 8, and preserves channel order', async () => {
    const channels = Array.from({ length: 12 }, (_, i) => `ch-${i}`)
    let depLoads = 0
    let active = 0
    let maxActive = 0

    const results = await withFetch((async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      const channel = url.searchParams.get('channel') ?? ''
      const idx = Number(channel.replace('ch-', ''))
      active++
      maxActive = Math.max(maxActive, active)
      // Invert latency so later channels finish first.
      await new Promise(resolve => setTimeout(resolve, Math.max(1, 15 - idx)))
      active--
      return jsonResponse({
        disable_auto_update: 'none',
        bundle_id: 100 + idx,
        bundle_name: `1.0.${idx}`,
        min_update_version: '1.0.0',
        native_packages: [
          {
            name: '@capgo/capacitor-updater',
            version: idx === 5 ? '9.0.0' : '8.0.0',
            native: true,
          },
        ],
      })
    }) as typeof fetch, () => runWithUploadReporter(silentReporter(), () => verifyCompatibilityForChannels(
      'api-key',
      { pm: 'npm', command: 'npm' },
      { apikey: 'api-key', apiHost: 'https://api.example.test' } as OptionsUpload,
      channels,
      'com.example.app',
      '2.0.0',
      'org-1',
      async () => {
        depLoads++
        await new Promise(resolve => setTimeout(resolve, 10))
        return [{
          name: '@capgo/capacitor-updater',
          version: '8.0.0',
          native: true,
        }]
      },
    )))

    expect(depLoads).toBe(1)
    expect(maxActive).toBeLessThanOrEqual(8)
    expect(maxActive).toBeGreaterThan(1)
    expect(results.map(r => r.channel)).toEqual(channels)
    expect(results[5].compatibility.result).toBe('incompatible')
    expect(results[0].compatibility.result).toBe('compatible')

    // When ignoreMetadataCheck is set, getLocalDependencies should not run at all.
    let ignoredDepLoads = 0
    await withFetch((async () => {
      return jsonResponse({ disable_auto_update: 'none', bundle_id: null, bundle_name: null })
    }) as typeof fetch, () => runWithUploadReporter(silentReporter(), () => verifyCompatibilityForChannels(
      'api-key',
      { pm: 'npm', command: 'npm' },
      { apikey: 'api-key', apiHost: 'https://api.example.test', ignoreMetadataCheck: true } as OptionsUpload,
      ['ch-0', 'ch-1'],
      'com.example.app',
      '2.0.0',
      'org-1',
      async () => {
        ignoredDepLoads++
        return []
      },
    )))
    expect(ignoredDepLoads).toBe(0)
  })

  it('keeps all target channels eligible when adding or rotating the manifest key with identical ZIP assets', () => {
    const options = { delta: true } as OptionsUpload
    expect(shouldCheckZipChecksum(options, null, false)).toBe(true)
    expect(shouldCheckZipChecksum(options, null, true)).toBe(false)
    expect(shouldCheckZipChecksum(options, 5000, false)).toBe(false)
  })

  it('checks channel checksums concurrently (bound 8) while preserving exact channel ordering', async () => {
    const channels = Array.from({ length: 12 }, (_, i) => `ch-${i}`)
    let active = 0
    let maxActive = 0

    const assigned = await withFetch((async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      const channel = url.searchParams.get('channel') ?? ''
      const idx = Number(channel.replace('ch-', ''))
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise(resolve => setTimeout(resolve, Math.max(1, 15 - idx)))
      active--
      return jsonResponse({
        bundle_id: 200 + idx,
        bundle_name: `1.0.${idx}`,
        checksum: idx % 3 === 0 ? 'same-checksum' : `other-${idx}`,
      })
    }) as typeof fetch, () => runWithUploadReporter(silentReporter(), () => getChannelsToAssignAfterChecksumCheck(
      'api-key',
      'com.example.app',
      channels,
      'same-checksum',
      { apiHost: 'https://api.example.test' },
    )))

    expect(maxActive).toBeLessThanOrEqual(8)
    expect(maxActive).toBeGreaterThan(1)
    expect(assigned).toEqual(channels.filter((_, i) => i % 3 !== 0))
  })

  it('preflights required channel assignments concurrently (bound 8), preserves Map order, and fails fast', async () => {
    const channels = Array.from({ length: 12 }, (_, i) => `ch-${i}`)
    let active = 0
    let maxActive = 0
    const fakeClient = { apikey: 'api-key', apiHost: 'https://api.example.test' } as unknown as CapgoClient

    const targetMap = await withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels')) {
        const channel = url.searchParams.get('name') ?? ''
        const idx = Number(channel.replace('ch-', ''))
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, Math.max(1, 15 - idx)))
        active--
        return jsonResponse([
          { id: 1000 + idx, name: channel, public: false, version: 1, version_info: null, rollout_version_info: null },
        ])
      }
      if (url.pathname.endsWith('/private/cli/permissions') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { permissions: string[] }
        return jsonResponse({
          permissions: Object.fromEntries(body.permissions.map(key => [key, true])),
        })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => runWithUploadReporter(silentReporter(), () => preflightRequiredChannelAssignments(
      fakeClient,
      'api-key',
      'com.example.app',
      [...channels, 'ch-0', 'ch-3'],
      false,
      undefined,
      false,
      { apiHost: 'https://api.example.test' },
    )))

    expect(maxActive).toBeLessThanOrEqual(8)
    expect(maxActive).toBeGreaterThan(1)
    expect(Array.from(targetMap.keys())).toEqual(channels)
    expect(targetMap.get('ch-4')?.id).toBe(1004)

    // Fail-fast when a channel lacks channel.promote_bundle
    const startedChannels: string[] = []
    await expect(withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels')) {
        const channel = url.searchParams.get('name') ?? ''
        startedChannels.push(channel)
        const idx = Number(channel.replace('ch-', ''))
        return jsonResponse([
          { id: 1000 + idx, name: channel, public: false, version: 1, version_info: null, rollout_version_info: null },
        ])
      }
      if (url.pathname.endsWith('/private/cli/permissions') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { permissions: string[], channel_id?: number }
        const allowed = body.channel_id !== 1001
        return jsonResponse({
          permissions: Object.fromEntries(body.permissions.map(key => [key, allowed])),
        })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => runWithUploadReporter(silentReporter(), () => preflightRequiredChannelAssignments(
      fakeClient,
      'api-key',
      'com.example.app',
      Array.from({ length: 20 }, (_, i) => `ch-${i}`),
      false,
      undefined,
      false,
      { apiHost: 'https://api.example.test' },
    )))).rejects.toThrow('lacks channel.promote_bundle')
    expect(startedChannels.length).toBeLessThan(20)
  })

  it('deduplicates linked bundles to delete by version.id preserving first updated channel order', () => {
    const selected = selectUniqueLinkedBundlesToDelete(
      [
        { channel: 'skipped', version: { id: 10, name: '1.0.0', deleted: false } },
        { channel: 'prod', version: { id: 10, name: '1.0.0', deleted: false } },
        { channel: 'beta', version: { id: 10, name: '1.0.0', deleted: false } },
        { channel: 'empty', version: null },
        { channel: 'qa', version: { id: 20, name: '1.1.0', deleted: false } },
        { channel: 'staging', version: { id: 20, name: '1.1.0', deleted: false } },
      ],
      new Set(['prod', 'beta', 'empty', 'qa', 'staging']),
    )

    expect(selected).toEqual([
      { channel: 'prod', version: { id: 10, name: '1.0.0', deleted: false } },
      { channel: 'qa', version: { id: 20, name: '1.1.0', deleted: false } },
    ])
  })
})

describe('multi-channel CLI command pools', () => {
  it('setDefaultDownloadChannel enables target completely before disabling remaining public channels in parallel', async () => {
    const channels = [
      { id: 1, name: 'target', public: false, version_info: null, rollout_version_info: null },
      ...Array.from({ length: 14 }, (_, i) => ({ id: i + 2, name: `old-${i}`, public: true, version_info: null, rollout_version_info: null })),
      { id: 99, name: 'private-ch', public: false, version_info: null, rollout_version_info: null },
    ]
    let targetEnableFinished = false
    let disableStartedBeforeTargetFinished = false
    let activeDisables = 0
    let maxActiveDisables = 0
    const disabledNames: string[] = []

    await withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels')) {
        return jsonResponse(channels)
      }
      if (url.pathname.endsWith('/channel') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { channel: string, public: boolean }
        if (body.channel === 'target' && body.public === true) {
          await new Promise(resolve => setTimeout(resolve, 25))
          targetEnableFinished = true
          return jsonResponse({ status: 'ok' })
        }
        if (!targetEnableFinished)
          disableStartedBeforeTargetFinished = true
        activeDisables++
        maxActiveDisables = Math.max(maxActiveDisables, activeDisables)
        await new Promise(resolve => setTimeout(resolve, 10))
        disabledNames.push(body.channel)
        activeDisables--
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => setDefaultDownloadChannel(
      { apikey: 'api-key', apiHost: 'https://api.example.test' },
      'com.example.app',
      'target',
    ))

    expect(targetEnableFinished).toBe(true)
    expect(disableStartedBeforeTargetFinished).toBe(false)
    expect(maxActiveDisables).toBeLessThanOrEqual(10)
    expect(maxActiveDisables).toBeGreaterThan(1)
    expect(disabledNames.sort()).toEqual(Array.from({ length: 14 }, (_, i) => `old-${i}`).sort())

    // If enabling target fails, zero other channels are disabled.
    let disabledAfterFailure = 0
    await expect(withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels'))
        return jsonResponse(channels)
      if (url.pathname.endsWith('/channel') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { channel: string, public: boolean }
        if (body.channel === 'target')
          return jsonResponse({ error: 'permission_denied' }, 403)
        disabledAfterFailure++
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => setDefaultDownloadChannel(
      { apikey: 'api-key', apiHost: 'https://api.example.test' },
      'com.example.app',
      'target',
    ))).rejects.toThrow('Could not update channel target')
    expect(disabledAfterFailure).toBe(0)
  })

  it('disableDownloadChannels disables public channels concurrently with bound 10', async () => {
    const channels = Array.from({ length: 15 }, (_, i) => ({
      id: i + 1,
      name: `pub-${i}`,
      public: true,
      version_info: null,
      rollout_version_info: null,
    }))
    let active = 0
    let maxActive = 0
    const disabled: string[] = []

    await withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels'))
        return jsonResponse(channels)
      if (url.pathname.endsWith('/channel') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { channel: string, public: boolean }
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 10))
        disabled.push(body.channel)
        active--
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => disableDownloadChannels(
      { apikey: 'api-key', apiHost: 'https://api.example.test' },
      'com.example.app',
    ))

    expect(maxActive).toBeLessThanOrEqual(10)
    expect(maxActive).toBeGreaterThan(1)
    expect(disabled.sort()).toEqual(channels.map(c => c.name).sort())
  })

  it('sendUpdateNotificationsForChannels preserves result order and caps concurrency at 10', async () => {
    const channels = Array.from({ length: 15 }, (_, i) => `ch-${i}`)
    let active = 0
    let maxActive = 0

    const results = await withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/notifications/update-check')) {
        const body = JSON.parse(String(init?.body)) as { channel: string }
        const idx = Number(body.channel.replace('ch-', ''))
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, Math.max(1, 20 - idx)))
        active--
        return jsonResponse({ queued: true, campaignId: `camp-${body.channel}` })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => sendUpdateNotificationsForChannels({
      appId: 'com.example.app',
      apikey: 'api-key',
      channels,
      silent: true,
    }))

    expect(maxActive).toBeLessThanOrEqual(10)
    expect(maxActive).toBeGreaterThan(1)
    expect(results.map(r => r.campaignId)).toEqual(channels.map(ch => `camp-${ch}`))
  })

  it('checkVersionNotUsedInChannel unlinks linked channels concurrently with bound 10', async () => {
    const linked = Array.from({ length: 15 }, (_, i) => ({
      id: i + 1,
      name: `linked-${i}`,
      version: i % 2 === 0 ? 42 : null,
      rollout_version: i % 2 === 1 ? 42 : null,
      version_info: null,
      rollout_version_info: null,
    }))
    let active = 0
    let maxActive = 0
    const unlinked = new Map<string, Record<string, unknown>>()
    const fakeClient = { apikey: 'api-key', apiHost: 'https://api.example.test' } as unknown as CapgoClient

    await withFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.pathname.endsWith('/private/cli/channels'))
        return jsonResponse(linked)
      if (url.pathname.endsWith('/channel') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise(resolve => setTimeout(resolve, 10))
        unlinked.set(String(body.channel), body)
        active--
        return jsonResponse({ status: 'ok' })
      }
      return jsonResponse({}, 404)
    }) as typeof fetch, () => checkVersionNotUsedInChannel(
      fakeClient,
      'com.example.app',
      { id: 42, name: '1.2.3' },
      { silent: true, autoUnlink: true, apikey: 'api-key', apiHost: 'https://api.example.test' },
    ))

    expect(maxActive).toBeLessThanOrEqual(10)
    expect(maxActive).toBeGreaterThan(1)
    expect(unlinked.size).toBe(15)
    expect(unlinked.get('linked-0')?.version).toBeNull()
    expect(unlinked.get('linked-1')?.rollout_version).toBeNull()
    expect(unlinked.get('linked-1')?.rollout_enabled).toBe(false)
  })

  it('runMigrateAppflow creates channels concurrently (bound 10), preserves order, and isolates failures', async () => {
    const dir = makeTempDir('capgo-appflow-pool-')
    const channelNames = Array.from({ length: 15 }, (_, i) => `env-${i}`)
    const exportPath = join(dir, 'appflow-export.json')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'pool-app',
      dependencies: { '@capacitor/core': '^7.0.0', '@capacitor/live-updates': '^0.4.0' },
    }))
    writeFileSync(join(dir, 'capacitor.config.json'), JSON.stringify({
      appId: 'com.example.poolapp',
      appName: 'Pool App',
      webDir: 'dist',
      plugins: { LiveUpdates: { appId: 'abc12345', channel: 'env-0', autoUpdateMethod: 'background' } },
    }))
    writeFileSync(exportPath, JSON.stringify({
      apps: [{
        id: 'abc12345',
        bundle_id: 'com.example.poolapp',
        channels: channelNames.map(name => ({ name })),
      }],
    }))

    let active = 0
    let maxActive = 0
    const result = await runMigrateAppflow(
      {
        dir,
        export: exportPath,
        apply: true,
        createChannels: true,
        apikey: 'api-key',
      },
      {
        checkRemoteConfig: async () => {},
        listChannels: async () => [{ name: 'env-2' }],
        addChannel: async (channel) => {
          const idx = Number(channel.replace('env-', ''))
          active++
          maxActive = Math.max(maxActive, active)
          await new Promise(resolve => setTimeout(resolve, Math.max(1, 20 - idx)))
          active--
          if (channel === 'env-7')
            throw new Error('rate limited')
          if (channel === 'env-11')
            return { name: channel, outcome: 'exists' }
          return { name: channel, outcome: 'created' }
        },
      },
    )

    expect(maxActive).toBeLessThanOrEqual(10)
    expect(maxActive).toBeGreaterThan(1)
    expect(result.channelResults.map(r => r.channel)).toEqual(channelNames)
    expect(result.channelResults[2]).toMatchObject({ channel: 'env-2', status: 'exists' })
    expect(result.channelResults[7]).toMatchObject({ channel: 'env-7', status: 'failed', reason: 'rate limited' })
    expect(result.channelResults[11]).toMatchObject({ channel: 'env-11', status: 'exists' })
    expect(result.channelResults[0]).toMatchObject({ channel: 'env-0', status: 'created' })
    expect(result.channelResults[14]).toMatchObject({ channel: 'env-14', status: 'created' })
  })
})

it('keeps required manifests out of cancellable ZIP recovery', () => {
  expect(zipUploadOrder({ tus: true } as OptionsUpload, true)).toBe('manifest-first')
  expect(zipUploadOrder({ tus: true } as OptionsUpload, false)).toBe('zip-first')
  expect(zipUploadOrder({ deltaOnly: true } as OptionsUpload, true)).toBe('skip')
})

it('requires the exact signature receipt only for pinned uploads', async () => {
  const signed = `mldsa65:${'a'.repeat(64)}:${'A'.repeat(4412)}`
  const send = (checksum: string, receipt?: string) => withFetch(
    (async () => jsonResponse({ status: 'ok', manifest_checksum: receipt })) as typeof fetch,
    () => setVersionManifest('api-key', 'app', '1.0.0', [], { apiHost: 'https://api.example.test' }, checksum),
  )
  await expect(send(signed)).rejects.toThrow('did not confirm')
  await expect(send(signed, 'different')).rejects.toThrow('did not confirm')
  await expect(send(signed, signed)).resolves.toBeUndefined()
  await expect(send('a'.repeat(64))).resolves.toBeUndefined()
})

it('never accepts a version lookup as proof of a completed pinned upload', async () => {
  const check = (pinned: boolean, exists: boolean) => withFetch(
    (async () => jsonResponse(exists ? [{ id: 1, name: '1.0.0', deleted: false, checksum: 'zip' }] : [])) as typeof fetch,
    () => runWithUploadReporter(silentReporter(), () => checkVersionExists('api-key', 'app', '1.0.0', {
      apiHost: 'https://api.example.test',
      versionExistsOk: true,
      interactive: false,
      pinned,
    })),
  )
  await expect(check(true, true)).rejects.toThrow('cannot confirm the stored signature')
  await expect(check(false, true)).resolves.toBe(true)
  await expect(check(true, false)).resolves.toBe(false)
})
