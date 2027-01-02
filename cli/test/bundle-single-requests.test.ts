import type { CapgoClient } from '../src/utils.ts'
import { describe, expect, it } from 'bun:test'
import { checkVersionNotUsedInChannel } from '../src/api/channels.ts'
import { deleteSpecificVersion, getVersionDataById } from '../src/api/versions.ts'
import { setChannelInternal } from '../src/channel/set.ts'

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

describe('deleteSpecificVersion', () => {
  it('deletes with a single DELETE /bundle on the 2026-10-22 contract', async () => {
    const { calls, invoke } = recordingInvoke([{ data: { status: 'ok', id: 7, name: '1.2.3' }, error: null }])
    await deleteSpecificVersion(client, 'com.test.app', '1.2.3', { silent: true, apikey: 'key', invoke })
    expect(calls).toEqual([{ path: 'bundle', method: 'DELETE', body: { app_id: 'com.test.app', version: '1.2.3' }, apiVersion: '2026-10-22' }])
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
})

