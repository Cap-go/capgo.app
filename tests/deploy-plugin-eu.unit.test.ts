import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { deployPluginEu, extractCustomDomains, PLUGIN_NEAR_SERVICE, syncWorkerCustomDomains } from '../scripts/deploy-plugin-eu.ts'
import { planNearCommand } from '../scripts/plugin-near.ts'

const EXPECTED_CUSTOM_DOMAINS = [
  'plugin.capgo.app',
  'plugin.eu.capgo.app',
  'plugin.me.capgo.app',
  'plugin.hk.capgo.app',
  'plugin.jp.capgo.app',
  'plugin.as.capgo.app',
  'plugin.na.capgo.app',
  'plugin.af.capgo.app',
  'plugin.oc.capgo.app',
  'plugin.sa.capgo.app',
]

function steps(upload: (output: string) => void) {
  const configs: unknown[] = []
  const order: string[] = []
  const run = {
    build: vi.fn(() => { order.push('build') }),
    upload: vi.fn((output: string) => {
      order.push('upload')
      upload(output)
    }),
    promote: vi.fn((_version: string, config: string) => {
      order.push('promote')
      configs.push(JSON.parse(readFileSync(config, 'utf8')))
    }),
    syncCustomDomains: vi.fn(async () => {
      order.push('syncCustomDomains')
      return []
    }),
  }
  return { run, configs, order }
}

describe('production plugin deployment', () => {
  it('deploys each newly uploaded Version ID at 100% across retries and syncs custom domains after promote', async () => {
    const ids = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']
    const { run, configs, order } = steps((output) => {
      writeFileSync(output, `${JSON.stringify({ type: 'wrangler-session' })}\n${JSON.stringify({ type: 'version-upload', worker_name: 'capgo_plugin-eu-prod', version_id: ids.shift() })}\n`)
    })
    await deployPluginEu(run)
    await deployPluginEu(run)
    expect(run.build).toHaveBeenCalledTimes(2)
    expect(run.promote.mock.calls.map(([version]) => version)).toEqual([
      '11111111-1111-1111-1111-111111111111',
      '22222222-2222-2222-2222-222222222222',
    ])
    expect(run.syncCustomDomains).toHaveBeenCalledTimes(2)
    expect(run.syncCustomDomains).toHaveBeenNthCalledWith(1, 'capgo_plugin-eu-prod', EXPECTED_CUSTOM_DOMAINS)
    expect(run.syncCustomDomains).toHaveBeenNthCalledWith(2, 'capgo_plugin-eu-prod', EXPECTED_CUSTOM_DOMAINS)
    expect(order).toEqual(['build', 'upload', 'promote', 'syncCustomDomains', 'build', 'upload', 'promote', 'syncCustomDomains'])
    // Routes stay out: the custom-domain API manages some of them.
    expect(configs[0]).toEqual(expect.objectContaining({ name: 'capgo_plugin-eu-prod', logpush: true, observability: expect.objectContaining({ enabled: true }) }))
    expect(configs[0]).not.toHaveProperty('routes')
    expect(run.upload.mock.calls.every(([output]) => !existsSync(output))).toBe(true)
  })

  it('does not deploy or sync custom domains after an upload failure', async () => {
    const { run } = steps(() => {
      throw new Error('upload failed')
    })
    await expect(deployPluginEu(run)).rejects.toThrow('upload failed')
    expect(run.promote).not.toHaveBeenCalled()
    expect(run.syncCustomDomains).not.toHaveBeenCalled()
  })

  it('does not sync custom domains when promote fails', async () => {
    const { run } = steps((output) => {
      writeFileSync(output, JSON.stringify({ type: 'version-upload', worker_name: 'capgo_plugin-eu-prod', version_id: '11111111-1111-1111-1111-111111111111' }))
    })
    run.promote.mockImplementation(() => {
      throw new Error('promote failed')
    })
    await expect(deployPluginEu(run)).rejects.toThrow('promote failed')
    expect(run.syncCustomDomains).not.toHaveBeenCalled()
  })

  it('does not fall back to an older version when the upload returns no ID', async () => {
    const { run } = steps((output) => {
      writeFileSync(output, JSON.stringify({ type: 'version-upload', worker_name: 'capgo_plugin-eu-prod', version_id: null }))
    })
    await expect(deployPluginEu(run)).rejects.toThrow('refusing to deploy another version')
    expect(run.promote).not.toHaveBeenCalled()
    expect(run.syncCustomDomains).not.toHaveBeenCalled()
  })

  it('leaves a domain on the near worker during a release, and moves it back when asked', async () => {
    const put: string[] = []
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT')
        put.push((JSON.parse(init.body as string) as { hostname: string }).hostname)
      return Response.json({ success: true, result: [{ hostname: 'plugin.capgo.app', service: PLUGIN_NEAR_SERVICE, environment: 'production', enabled: true }] })
    }) as unknown as typeof fetch
    const options = { token: 'fake-token', accountId: '00000000000000000000000000000001', fetcher }
    const hosts = ['plugin.capgo.app', 'plugin.eu.capgo.app']
    expect(await syncWorkerCustomDomains('capgo_plugin-eu-prod', hosts, { ...options, keepOn: PLUGIN_NEAR_SERVICE })).toEqual(['plugin.eu.capgo.app'])
    expect(await syncWorkerCustomDomains('capgo_plugin-eu-prod', ['plugin.capgo.app'], options)).toEqual(['plugin.capgo.app'])
    expect(put).toEqual(['plugin.eu.capgo.app', 'plugin.capgo.app'])
  })

  it('plans only the supported near worker commands, and moves devices onto a pass-through', () => {
    const near = 'capgo_plugin-near-prod'
    for (const value of ['off', 'shadow', 'shadow:5%', '0.5%', '100%', 'on'])
      expect(planNearCommand(['answer', value.toUpperCase()])).toEqual([{ kind: 'answer', value }])
    expect(planNearCommand(['domain', 'probe'])).toEqual([{ kind: 'domain', hostname: 'plugin-near.capgo.app', service: near }])
    expect(planNearCommand(['domain', 'near'])).toEqual([{ kind: 'answer', value: 'off' }, { kind: 'domain', hostname: 'plugin.capgo.app', service: near }])
    expect(planNearCommand(['domain', 'eu'])).toEqual([{ kind: 'domain', hostname: 'plugin.capgo.app', service: 'capgo_plugin-eu-prod' }])
    for (const args of [[], ['answer'], ['answer', '5'], ['answer', '101%'], ['answer', 'shadow:'], ['answer', 'shadow:on'], ['domain', 'na'], ['domain', 'toString'], ['domain', 'near', 'eu'], ['deploy', 'near']])
      expect(() => planNearCommand(args)).toThrow('Usage')
  })

  it('extracts only custom_domain routes', () => {
    expect(extractCustomDomains(undefined)).toEqual([])
    expect(extractCustomDomains([
      'api.capgo.app/updates*',
      { pattern: 'api.capgo.app/stats', zone_name: 'capgo.app' },
      { pattern: 'plugin.na.capgo.app', custom_domain: true },
      { pattern: 'plugin.eu.capgo.app', custom_domain: false },
    ])).toEqual(['plugin.na.capgo.app'])
  })

  it('skips attached EU domains, updates missing or moved domains with PUT, and never calls DELETE', async () => {
    const calls: Array<{ url: string, method: string, body?: unknown }> = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ url, method, body })
      if (method === 'GET') {
        return Response.json({
          success: true,
          result: [
            { hostname: 'plugin.eu.capgo.app', service: 'capgo_plugin-eu-prod', environment: 'production', enabled: true },
            { hostname: 'plugin.capgo.app', service: 'capgo_plugin-eu-prod', environment: null, enabled: true },
            { hostname: 'plugin.na.capgo.app', service: 'capgo_plugin-na-prod', environment: 'production', enabled: true },
            { hostname: 'plugin.sa.capgo.app', service: 'capgo_plugin-eu-prod', environment: 'production', enabled: false },
          ],
        })
      }
      return Response.json({ success: true, result: body })
    }) as unknown as typeof fetch

    const updated = await syncWorkerCustomDomains(
      'capgo_plugin-eu-prod',
      ['plugin.eu.capgo.app', 'plugin.capgo.app', 'plugin.na.capgo.app', 'plugin.sa.capgo.app', 'plugin.as.capgo.app'],
      { token: 'fake-token', accountId: '00000000000000000000000000000001', fetcher },
    )

    expect(updated).toEqual(['plugin.na.capgo.app', 'plugin.sa.capgo.app', 'plugin.as.capgo.app'])
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
    expect(calls[0]).toEqual({
      url: 'https://api.cloudflare.com/client/v4/accounts/00000000000000000000000000000001/workers/domains?zone_id=7fe39404d772c5a0b4444f5a0475a586',
      method: 'GET',
      body: undefined,
    })
    expect(calls.slice(1)).toEqual(['plugin.na.capgo.app', 'plugin.sa.capgo.app', 'plugin.as.capgo.app'].map(hostname => ({
      url: 'https://api.cloudflare.com/client/v4/accounts/00000000000000000000000000000001/workers/domains',
      method: 'PUT',
      body: {
        enabled: true,
        environment: 'production',
        hostname,
        override_existing_origin: true,
        previews_enabled: false,
        service: 'capgo_plugin-eu-prod',
        zone_id: '7fe39404d772c5a0b4444f5a0475a586',
        zone_name: 'capgo.app',
      },
    })))
  })

  it('rejects hostnames outside capgo.app and surfaces Cloudflare API errors', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch
    await expect(syncWorkerCustomDomains('capgo_plugin-eu-prod', ['plugin.example.com'], {
      token: 'fake-token',
      accountId: '00000000000000000000000000000001',
      fetcher,
    })).rejects.toThrow('outside capgo.app')
    expect(fetcher).not.toHaveBeenCalled()

    const failingList = vi.fn(async () => Response.json({
      success: false,
      errors: [{ code: 10000, message: 'Authentication error' }],
    }, { status: 403 })) as unknown as typeof fetch
    await expect(syncWorkerCustomDomains('capgo_plugin-eu-prod', ['plugin.na.capgo.app'], {
      token: 'fake-token',
      accountId: '00000000000000000000000000000001',
      fetcher: failingList,
    })).rejects.toThrow('(HTTP 403): 10000 Authentication error')

    const failingPut = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET')
        return Response.json({ success: true, result: [] })
      return Response.json({ success: false, errors: [{ code: 10014, message: 'Hostname conflict' }] }, { status: 409 })
    }) as unknown as typeof fetch
    await expect(syncWorkerCustomDomains('capgo_plugin-eu-prod', ['plugin.na.capgo.app'], {
      token: 'fake-token',
      accountId: '00000000000000000000000000000001',
      fetcher: failingPut,
    })).rejects.toThrow('(HTTP 409): 10014 Hostname conflict')
  })
})
