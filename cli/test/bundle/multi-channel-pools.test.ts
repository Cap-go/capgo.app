import { rmSync } from 'node:fs'
import { env } from 'node:process'
import { afterEach, describe, expect, it } from 'bun:test'
import { setDefaultDownloadChannel } from '../../src/app/default-channels'

const tempDirs: string[] = []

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
})
