import type { CapgoClient } from '../src/utils.ts'
import { describe, expect, it } from 'bun:test'
import { checkVersionNotUsedInChannel } from '../src/api/channels.ts'
import { cleanupAppVersions, deleteSpecificVersion, getLatestAppVersion, getVersionData, getVersionDataById } from '../src/api/versions.ts'
import { setChannelInternal } from '../src/channel/set.ts'
import { CliUserError } from '../src/shared/cli-user-error.ts'
import { invokeCapgoCliApi } from '../src/utils.ts'

interface InvokeCall {
  path: string
  method: string
  body: unknown
  apiVersion?: string
}

function makeBundleApiError(payload: { error: string, message: string, moreInfo?: Record<string, unknown> }, status: number) {
  const response = new Response(JSON.stringify(payload), { status })
  return Object.assign(new Error('Edge Function returned a non-2xx status code'), { context: response })
}

function recordingInvoke(responses: Array<{ data: unknown, error: Error | null }>) {
  const calls: InvokeCall[] = []
  const invoke = (async (path: string, options: { method: string, body: unknown, apiVersion?: string }) => {
    calls.push({ path, method: options.method, body: options.body, ...(options.apiVersion ? { apiVersion: options.apiVersion } : {}) })
    const response = responses.shift()
    if (!response)
      throw new Error(`unexpected request ${options.method} ${path}`)
    return response
  }) as any
  return { calls, invoke }
}

const client = {} as CapgoClient
const bundleRow = { id: 7, name: '1.2.3', app_id: 'com.test.app', created_at: '2024-01-01T00:00:00.000Z', deleted: false }

describe('bundle lookups use one filtered request', () => {
  it('getVersionData filters by name instead of paging every bundle', async () => {
    const { calls, invoke } = recordingInvoke([{ data: [bundleRow], error: null }])
    const row = await getVersionData('key', 'com.test.app', '1.2.3', { silent: true, invoke })
    expect(row.id).toBe(7)
    expect(calls).toHaveLength(1)
    const url = new URL(calls[0].path, 'https://example.test/')
    expect(url.searchParams.get('version')).toBe('1.2.3')
    expect(url.searchParams.has('page')).toBe(false)
  })

  it('getVersionData reports a missing bundle as a CliUserError', async () => {
    const { invoke } = recordingInvoke([{ data: [], error: null }])
    await expect(getVersionData('key', 'com.test.app', '9.9.9', { silent: true, invoke }))
      .rejects
      .toThrow(CliUserError)
  })

  it('getVersionDataById filters by id', async () => {
    const { calls, invoke } = recordingInvoke([{ data: [bundleRow], error: null }])
    const row = await getVersionDataById('key', 'com.test.app', 7, { silent: true, invoke })
    expect(row?.name).toBe('1.2.3')
    expect(calls).toHaveLength(1)
    expect(new URL(calls[0].path, 'https://example.test/').searchParams.get('id')).toBe('7')
  })

  it('getLatestAppVersion reads a single one-row page', async () => {
    const { calls, invoke } = recordingInvoke([{ data: [{ ...bundleRow, id: 100 }], error: null }])
    const row = await getLatestAppVersion('key', 'com.test.app', { silent: true, invoke })
    expect(row?.id).toBe(100)
    expect(calls).toHaveLength(1)
    const url = new URL(calls[0].path, 'https://example.test/')
    expect(url.searchParams.get('page')).toBe('0')
    expect(url.searchParams.get('limit')).toBe('1')
    expect(url.searchParams.has('fields')).toBe(false)
  })

  it('forwards fields=summary on getVersionData, getVersionDataById, and getLatestAppVersion', async () => {
    const { calls, invoke } = recordingInvoke([
      { data: [bundleRow], error: null },
      { data: [bundleRow], error: null },
      { data: [bundleRow], error: null },
    ])
    await getVersionData('key', 'com.test.app', '1.2.3', { silent: true, fields: 'summary', invoke })
    await getVersionDataById('key', 'com.test.app', 7, { silent: true, fields: 'summary', invoke })
    await getLatestAppVersion('key', 'com.test.app', { silent: true, fields: 'summary', invoke })

    expect(calls).toHaveLength(3)
    for (const call of calls) {
      const url = new URL(call.path, 'https://example.test/')
      expect(url.searchParams.get('fields')).toBe('summary')
    }
  })
})

describe('deleteSpecificVersion', () => {
  it('deletes with a single DELETE /bundle on the 2026-10-22 contract', async () => {
    const { calls, invoke } = recordingInvoke([{ data: { status: 'ok', id: 7, name: '1.2.3' }, error: null }])
    await deleteSpecificVersion(client, 'com.test.app', '1.2.3', { silent: true, apikey: 'key', invoke })
    expect(calls).toEqual([{ path: 'bundle', method: 'DELETE', body: { app_id: 'com.test.app', version: '1.2.3' }, apiVersion: '2026-10-22' }])
  })

  it('reports a missing bundle from the single request', async () => {
    const { calls, invoke } = recordingInvoke([
      { data: null, error: makeBundleApiError({ error: 'bundle_not_found', message: 'Bundle not found' }, 404) },
    ])
    await expect(deleteSpecificVersion(client, 'com.test.app', '9.9.9', { silent: true, apikey: 'key', invoke }))
      .rejects
      .toThrow('App version com.test.app@9.9.9 doesn\'t exist')
    expect(calls).toHaveLength(1)
  })

  it('surfaces a linked refusal without a bundle id as a delete error', async () => {
    const { calls, invoke } = recordingInvoke([{
      data: null,
      error: makeBundleApiError({ error: 'bundle_linked', message: 'Bundle is linked to a channel' }, 409),
    }])
    await expect(deleteSpecificVersion(client, 'com.test.app', '1.2.3', { silent: true, apikey: 'key', invoke }))
      .rejects
      .toThrow(/Could not delete bundle for app com\.test\.app: bundle_linked/)
    expect(calls).toHaveLength(1)
  })

  it('surfaces database failures as delete errors', async () => {
    const { invoke } = recordingInvoke([{ data: null, error: makeBundleApiError({ error: 'cannot_get_bundle', message: 'Cannot get bundle' }, 400) }])
    await expect(deleteSpecificVersion(client, 'com.test.app', '1.2.3', { silent: true, apikey: 'key', invoke }))
      .rejects
      .toThrow(/Could not delete bundle for app com\.test\.app: cannot_get_bundle/)
  })

  it('surfaces permission errors', async () => {
    const { invoke } = recordingInvoke([{
      data: null,
      error: makeBundleApiError({ error: 'cannot_delete_bundle', message: 'You can\'t delete bundles of this app' }, 403),
    }])
    await expect(deleteSpecificVersion(client, 'com.test.app', '1.2.3', { silent: true, apikey: 'key', invoke }))
      .rejects
      .toThrow(/Cannot delete bundles for app com\.test\.app/)
  })
})

describe('cleanupAppVersions', () => {
  it('sends the whole cleanup to the API in one request', async () => {
    const result = { active: 3, total: 3, kept: [{ id: 3, name: '1.0.2', created_at: null, linked: false }], removed: [{ id: 1, name: '1.0.0', created_at: null, linked: false }], dry_run: true }
    const { calls, invoke } = recordingInvoke([{ data: result, error: null }])
    const data = await cleanupAppVersions('com.test.app', { keep: 1, bundle: '1.0.0', ignoreChannel: true, dryRun: true }, { apikey: 'key', silent: true, invoke })
    expect(data).toEqual(result)
    expect(calls).toEqual([{
      path: 'bundle/cleanup',
      method: 'POST',
      body: { app_id: 'com.test.app', keep: 1, bundle: '1.0.0', ignore_channel: true, dry_run: true },
    }])
  })

  it('sends the confirmed ids with the execute request', async () => {
    const { calls, invoke } = recordingInvoke([{ data: { active: 2, total: 2, kept: [], removed: [], dry_run: false }, error: null }])
    await cleanupAppVersions('com.test.app', { keep: 1, dryRun: false, ids: [4, 5] }, { apikey: 'key', silent: true, invoke })
    expect(calls[0].body).toEqual({ app_id: 'com.test.app', keep: 1, ignore_channel: false, dry_run: false, ids: [4, 5] })
  })

  it('reports a missing cleanup route as an unsupported API, not a missing app', async () => {
    const { invoke } = recordingInvoke([{ data: null, error: makeBundleApiError({ error: 'not_found', message: 'Not Found' }, 404) }])
    await expect(cleanupAppVersions('com.test.app', { keep: 1, dryRun: true }, { apikey: 'key', silent: true, invoke }))
      .rejects
      .toThrow(/does not support server-side bundle cleanup/)
  })

  it('rejects an unexpected response shape', async () => {
    const { invoke } = recordingInvoke([{ data: { status: 'ok' }, error: null }])
    await expect(cleanupAppVersions('com.test.app', { keep: 1, dryRun: false }, { apikey: 'key', silent: true, invoke }))
      .rejects
      .toThrow(/unexpected response/)
  })
})

describe('checkVersionNotUsedInChannel', () => {
  it('asks the API only for channels linked to the bundle', async () => {
    const urls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      urls.push(String(input))
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
    try {
      const target = { apikey: 'key', apiHost: 'http://127.0.0.1:9' } as CapgoClient
      await checkVersionNotUsedInChannel(target, 'com.test.app', bundleRow as any, { silent: true, apikey: 'key' })
    }
    finally {
      globalThis.fetch = originalFetch
    }
    expect(urls).toHaveLength(1)
    const url = new URL(urls[0])
    expect(url.pathname).toEndWith('/private/cli/channels')
    expect(url.searchParams.get('linked_version_id')).toBe('7')
  })
})

/** Serves the channel calls `checkVersionNotUsedInChannel` makes: one linked channel, then the unlink POST. */
async function withLinkedChannelApi<T>(fn: (target: CapgoClient, requests: { method: string, path: string, body: unknown }[]) => Promise<T>) {
  const requests: { method: string, path: string, body: unknown }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    requests.push({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const body = url.pathname.endsWith('/private/cli/channels')
      ? [{ id: 1, name: 'production', version: 7, rollout_version: null }]
      : { status: 'ok' }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  try {
    return await fn({ apikey: 'key', apiHost: 'http://127.0.0.1:9' } as CapgoClient, requests)
  }
  finally {
    globalThis.fetch = originalFetch
  }
}

describe('deleteSpecificVersion on a linked bundle', () => {
  it('unlinks with the id from the 409 and retries the delete', async () => {
    const { calls, invoke } = recordingInvoke([
      { data: null, error: makeBundleApiError({ error: 'bundle_linked', message: 'linked', moreInfo: { bundle_id: 7, channels: ['production'] } }, 409) },
      { data: { status: 'ok' }, error: null },
    ])
    const requests = await withLinkedChannelApi(async (target, requests) => {
      await deleteSpecificVersion(target, 'com.test.app', '1.2.3', { silent: true, autoUnlink: true, apikey: 'key', invoke })
      return requests
    })
    expect(calls.map(call => call.method)).toEqual(['DELETE', 'DELETE'])
    expect(requests.map(request => `${request.method} ${request.path}`)).toEqual(['GET /private/cli/channels', 'POST /channel'])
    expect(requests[1].body).toMatchObject({ app_id: 'com.test.app', channel: 'production', version: null })
  })

  it('looks the id up once with fields=summary on backends that answer cannot_delete_linked_version', async () => {
    const { calls, invoke } = recordingInvoke([
      { data: null, error: makeBundleApiError({ error: 'cannot_delete_linked_version', message: 'linked' }, 400) },
      { data: [bundleRow], error: null },
      { data: { status: 'ok' }, error: null },
    ])
    await withLinkedChannelApi(target => deleteSpecificVersion(target, 'com.test.app', '1.2.3', { silent: true, autoUnlink: true, apikey: 'key', invoke }))
    expect(calls.map(call => `${call.method} ${call.path.split('?')[0]}`)).toEqual(['DELETE bundle', 'GET bundle', 'DELETE bundle'])
    const lookupUrl = new URL(calls[1].path, 'https://example.test/')
    expect(lookupUrl.searchParams.get('fields')).toBe('summary')
  })

  it('reports a bundle deleted before the retry as missing', async () => {
    const { invoke } = recordingInvoke([
      { data: null, error: makeBundleApiError({ error: 'bundle_linked', message: 'linked', moreInfo: { bundle_id: 7 } }, 409) },
      { data: null, error: makeBundleApiError({ error: 'bundle_not_found', message: 'Bundle not found' }, 404) },
    ])
    await expect(withLinkedChannelApi(target => deleteSpecificVersion(target, 'com.test.app', '1.2.3', { silent: true, autoUnlink: true, apikey: 'key', invoke })))
      .rejects
      .toThrow('App version com.test.app@1.2.3 doesn\'t exist')
  })
})

describe('invokeCapgoCliApi', () => {
  it('sends the per-request apiVersion as the capgo_api header', async () => {
    const seen: Record<string, string>[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>)
      return new Response('{"status":"ok"}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch
    try {
      await invokeCapgoCliApi('bundle', { apikey: 'key', method: 'DELETE', body: {}, apiHost: 'http://127.0.0.1:9', apiVersion: '2026-10-22', instrument: false })
      await invokeCapgoCliApi('bundle', { apikey: 'key', method: 'GET', apiHost: 'http://127.0.0.1:9', instrument: false })
    }
    finally {
      globalThis.fetch = originalFetch
    }
    expect(seen[0].capgo_api).toBe('2026-10-22')
    expect(seen[1].capgo_api).toBe('2025-10-01')
  })
})

interface RecordedChannelSetRequest {
  method: string
  pathname: string
  searchParams: URLSearchParams
  body: unknown
}

async function withChannelSetApi(
  config: {
    existingChannel?: Record<string, unknown>
    bundlesByName?: Record<string, Record<string, unknown>>
    bundlesById?: Record<number, Record<string, unknown>>
    latestBundle?: Record<string, unknown>
  },
  fn: (apiHost: string, requests: RecordedChannelSetRequest[]) => Promise<void>,
) {
  const requests: RecordedChannelSetRequest[] = []
  const originalFetch = globalThis.fetch
  const channelRow = {
    id: 42,
    name: 'production',
    app_id: 'com.test.app',
    version: 1,
    rollout_version: null,
    version_info: { id: 1, name: '1.0.0', deleted: false },
    rollout_version_info: null,
    ...config.existingChannel,
  }

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ method, pathname: url.pathname, searchParams: url.searchParams, body })

    if (url.pathname.endsWith('/private/cli/preflight')) {
      return new Response(JSON.stringify({ user_id: 'user-1', org_id: 'org-1', app_id: 'com.test.app', warnings: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.pathname.endsWith('/private/cli/channels')) {
      return new Response(JSON.stringify([channelRow]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.pathname.endsWith('/channel/current-bundle')) {
      return new Response(JSON.stringify({ bundle_name: '1.0.0', bundle_id: 1, disable_auto_update: 'none', native_packages: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.pathname.endsWith('/bundle') && method === 'GET') {
      const version = url.searchParams.get('version')
      const id = url.searchParams.get('id')
      if (version && config.bundlesByName?.[version]) {
        return new Response(JSON.stringify([config.bundlesByName[version]]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (id && config.bundlesById?.[Number(id)]) {
        return new Response(JSON.stringify([config.bundlesById[Number(id)]]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.searchParams.get('limit') === '1' && config.latestBundle) {
        return new Response(JSON.stringify([config.latestBundle]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  try {
    await fn('http://127.0.0.1:9', requests)
  }
  finally {
    globalThis.fetch = originalFetch
  }
}

describe('setChannelInternal bundle fetch optimization', () => {
  it('uses fields=summary and makes 0 redundant getVersionDataById calls when setting bundle + rollout + percentage with ignoreMetadataCheck', async () => {
    const v1 = { id: 10, name: '1.2.3', app_id: 'com.test.app', deleted: false }
    const v2 = { id: 11, name: '1.2.4', app_id: 'com.test.app', deleted: false }

    await withChannelSetApi({
      bundlesByName: { '1.2.3': v1, '1.2.4': v2 },
      bundlesById: { 10: v1, 11: v2 },
    }, async (apiHost, requests) => {
      await setChannelInternal('production', 'com.test.app', {
        apikey: 'test-key',
        apiHost,
        bundle: '1.2.3',
        rolloutBundle: '1.2.4',
        rolloutPercentage: 25,
        ignoreMetadataCheck: true,
      }, true, false)

      const bundleGets = requests.filter(r => r.method === 'GET' && r.pathname.endsWith('/bundle'))
      expect(bundleGets).toHaveLength(2)
      expect(bundleGets.every(r => r.searchParams.get('fields') === 'summary')).toBe(true)
      expect(bundleGets.some(r => r.searchParams.has('id'))).toBe(false)

      const channelPost = requests.find(r => r.method === 'POST' && r.pathname.endsWith('/channel'))
      expect(channelPost?.body).toMatchObject({
        app_id: 'com.test.app',
        channel: 'production',
        version: '1.2.3',
        rolloutVersion: '1.2.4',
        rolloutPercentageBps: 2500,
        rolloutEnabled: true,
      })
    })
  })

  it('uses fields=summary and makes 0 redundant id fetches for latestRemote + channel settings with ignoreMetadataCheck', async () => {
    const latest = { id: 99, name: '2.0.0', app_id: 'com.test.app', deleted: false }

    await withChannelSetApi({
      latestBundle: latest,
      bundlesById: { 99: latest },
    }, async (apiHost, requests) => {
      await setChannelInternal('production', 'com.test.app', {
        apikey: 'test-key',
        apiHost,
        latestRemote: true,
        state: 'default',
        ignoreMetadataCheck: true,
      }, true, false)

      const bundleGets = requests.filter(r => r.method === 'GET' && r.pathname.endsWith('/bundle'))
      expect(bundleGets).toHaveLength(1)
      expect(bundleGets[0].searchParams.get('limit')).toBe('1')
      expect(bundleGets[0].searchParams.get('fields')).toBe('summary')
      expect(bundleGets[0].searchParams.has('id')).toBe(false)

      const channelPost = requests.find(r => r.method === 'POST' && r.pathname.endsWith('/channel'))
      expect(channelPost?.body).toMatchObject({
        app_id: 'com.test.app',
        channel: 'production',
        version: '2.0.0',
        public: true,
      })
    })
  })

  it('reuses existingChannel.rollout_version_info.name for rolloutPromote with ignoreMetadataCheck (0 GET /bundle calls)', async () => {
    await withChannelSetApi({
      existingChannel: {
        rollout_version: 11,
        rollout_version_info: { id: 11, name: '1.2.4', deleted: false },
      },
    }, async (apiHost, requests) => {
      await setChannelInternal('production', 'com.test.app', {
        apikey: 'test-key',
        apiHost,
        rolloutPromote: true,
        ignoreMetadataCheck: true,
      }, true, false)

      const bundleGets = requests.filter(r => r.method === 'GET' && r.pathname.endsWith('/bundle'))
      expect(bundleGets).toHaveLength(0)

      const channelPost = requests.find(r => r.method === 'POST' && r.pathname.endsWith('/channel'))
      expect(channelPost?.body).toMatchObject({
        app_id: 'com.test.app',
        channel: 'production',
        version: '1.2.4',
        rolloutVersion: null,
        rolloutEnabled: false,
        rolloutPercentageBps: 0,
      })
    })
  })

  it('preserves full bundle fields when metadata compatibility check runs and still avoids redundant id re-fetches', async () => {
    const v1 = { id: 10, name: '1.2.3', app_id: 'com.test.app', deleted: false, native_packages: [] }
    const v2 = { id: 11, name: '1.2.4', app_id: 'com.test.app', deleted: false, native_packages: [] }

    // bundle + settings (without ignoreMetadataCheck): 1 full GET /bundle?version=..., 0 id re-fetches
    await withChannelSetApi({
      bundlesByName: { '1.2.3': v1 },
      bundlesById: { 10: v1 },
    }, async (apiHost, requests) => {
      await setChannelInternal('production', 'com.test.app', {
        apikey: 'test-key',
        apiHost,
        bundle: '1.2.3',
        state: 'default',
      }, true, false)

      const bundleGets = requests.filter(r => r.method === 'GET' && r.pathname.endsWith('/bundle'))
      expect(bundleGets).toHaveLength(1)
      expect(bundleGets[0].searchParams.get('version')).toBe('1.2.3')
      expect(bundleGets[0].searchParams.has('fields')).toBe(false)
      expect(bundleGets[0].searchParams.has('id')).toBe(false)

      const channelPost = requests.find(r => r.method === 'POST' && r.pathname.endsWith('/channel'))
      expect(channelPost?.body).toMatchObject({ version: '1.2.3', public: true })
    })

    // rolloutPromote (without ignoreMetadataCheck): 1 full GET /bundle?id=11 for compatibility, 0 second id re-fetch
    await withChannelSetApi({
      existingChannel: {
        rollout_version: 11,
        rollout_version_info: { id: 11, name: '1.2.4', deleted: false },
      },
      bundlesById: { 11: v2 },
    }, async (apiHost, requests) => {
      await setChannelInternal('production', 'com.test.app', {
        apikey: 'test-key',
        apiHost,
        rolloutPromote: true,
      }, true, false)

      const bundleGets = requests.filter(r => r.method === 'GET' && r.pathname.endsWith('/bundle'))
      expect(bundleGets).toHaveLength(1)
      expect(bundleGets[0].searchParams.get('id')).toBe('11')
      expect(bundleGets[0].searchParams.has('fields')).toBe(false)

      const channelPost = requests.find(r => r.method === 'POST' && r.pathname.endsWith('/channel'))
      expect(channelPost?.body).toMatchObject({ version: '1.2.4', rolloutVersion: null })
    })
  })
})

