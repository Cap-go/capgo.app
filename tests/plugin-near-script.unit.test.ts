import { describe, expect, it, vi } from 'vitest'
import { checkPassThrough, guardNearRoute, planNearCommand, setNearRoute } from '../scripts/plugin-near.ts'

const NEAR = 'capgo_plugin-near-prod'
const ROUTE = { id: 'near-route', pattern: 'plugin.capgo.app/updates', script: NEAR }
/** Other routes of the zone, which must never change. */
const OTHERS = [{ id: 'a', pattern: 'api.capgo.app/updates*', script: 'capgo_plugin-eu-prod' }, { id: 'b', pattern: 'plugin.capgo.app/updates*', script: NEAR }]

function routesApi(routes: object[], reply = () => Response.json({ success: true, result: {} })) {
  const changes: [string, string, unknown][] = []
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET')
      return Response.json({ success: true, result: routes })
    changes.push([init!.method!, String(input).replace(/^.*\/workers\/routes/, ''), init!.body ? JSON.parse(init!.body as string) : undefined])
    return reply()
  }) as unknown as typeof fetch
  return { changes, options: { token: 'fake-token', fetcher } }
}

describe('near worker commands', () => {
  it('plans only the supported ones, and puts devices on a checked pass-through', () => {
    for (const value of ['off', 'shadow', 'shadow:5%', '0.5%', '100%', 'on'])
      expect(planNearCommand(['answer', value.toUpperCase()])).toEqual([{ kind: 'answer', value }])
    expect(planNearCommand(['probe'])).toEqual([{ kind: 'probe' }])
    expect(planNearCommand(['guard'])).toEqual([{ kind: 'guard' }])
    expect(planNearCommand(['route', 'on'])).toEqual([{ kind: 'answer', value: 'off' }, { kind: 'check' }, { kind: 'route', on: true }])
    // Nothing that could fail comes before the rollback itself.
    expect(planNearCommand(['route', 'off'])).toEqual([{ kind: 'route', on: false }])
    for (const args of [[], ['answer'], ['answer', '5'], ['answer', '101%'], ['answer', 'shadow:'], ['answer', 'shadow:on'], ['route'], ['route', 'near'], ['route', 'on', 'off'], ['probe', 'on'], ['domain', 'near'], ['toString']])
      expect(() => planNearCommand(args)).toThrow('Usage')
  })

  it('adds and removes one route, and no other', async () => {
    const add = routesApi(OTHERS)
    expect(await setNearRoute(true, add.options)).toBe(true)
    expect(add.changes).toEqual([['POST', '', { pattern: ROUTE.pattern, script: NEAR }]])
    const remove = routesApi([...OTHERS, ROUTE])
    expect(await setNearRoute(false, remove.options)).toBe(true)
    expect(remove.changes).toEqual([['DELETE', '/near-route', undefined]])
  })

  it('can be repeated', async () => {
    const present = routesApi([ROUTE])
    const absent = routesApi(OTHERS)
    expect(await setNearRoute(true, present.options)).toBe(false)
    expect(await setNearRoute(false, absent.options)).toBe(false)
    expect([...present.changes, ...absent.changes]).toEqual([])
  })

  it('leaves a route of another worker alone, and reports refusals', async () => {
    const taken = routesApi([{ ...ROUTE, script: 'other' }])
    for (const on of [true, false])
      await expect(setNearRoute(on, taken.options)).rejects.toThrow('already belongs to other')
    expect(taken.changes).toEqual([])
    const refused = routesApi([], () => Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 403 }))
    await expect(setNearRoute(true, refused.options)).rejects.toThrow('HTTP 403')
  })

  it.each([
    ['works', { status: 400, source: 'capgo_plugin-eu-prod-1.0.0' }, true],
    ['is down', { status: 530, source: undefined }, false],
    ['answers differently', { status: 500, source: 'capgo_plugin-eu-prod-1.0.0' }, false],
    ['is not in front of the EU worker', { status: 400, source: 'capgo_plugin-near-prod-1.0.0' }, false],
  ] as const)('allows the route only when the probe host %s', async (_name, probe, allowed) => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const { status, source } = String(input).includes('plugin-near.') ? probe : { status: 400, source: 'capgo_plugin-eu-prod-1.0.0' }
      return new Response('{}', { status, headers: source ? { 'X-Worker-Source': source } : {} })
    }) as unknown as typeof fetch
    if (allowed)
      await expect(checkPassThrough(fetcher)).resolves.toBeUndefined()
    else
      await expect(checkPassThrough(fetcher)).rejects.toThrow('No route was added')
  })

  describe('guard', () => {
    /** A zone and its live path. `live` answers the nth test request; the route changes take effect at once. */
    function zone(live: (count: number, routed: boolean) => Response | Error, { routed = false, addFails = false } = {}) {
      const state = { routed, probes: 0, changes: [] as string[] }
      const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).startsWith('https://api.cloudflare.com/')) {
          expect([String(input), init?.method, init?.body]).toEqual(['https://plugin.capgo.app/updates', 'POST', '{}'])
          const answer = live(++state.probes, state.routed)
          if (answer instanceof Error)
            throw answer
          return answer
        }
        if (init?.method === 'GET')
          return Response.json({ success: true, result: state.routed ? [...OTHERS, ROUTE] : OTHERS })
        state.changes.push(init!.method!)
        state.routed = init!.method === 'POST'
        if (addFails && state.routed)
          throw new Error('timed out')
        return Response.json({ success: true, result: {} })
      }) as unknown as typeof fetch
      return { state, options: { token: 'fake-token', fetcher, pauseMs: 0 } }
    }
    const healthy = () => new Response('{}', { status: 400, headers: { 'X-Worker-Source': 'capgo_plugin-eu-prod-1.0.0' } })

    it('keeps a route that works, even with a passing error', async () => {
      const { state, options } = zone(count => count % 25 === 0 ? new Error('network') : healthy())
      await guardNearRoute(true, options)
      expect(state).toEqual({ routed: true, probes: 60, changes: ['POST'] })
    })

    it.each([
      ['fails', () => new Response('error code: 1101', { status: 500 })],
      ['is refused by the snippet', () => new Response('{}', { status: 503 })],
      ['does not answer', () => new Error('timed out')],
      ['is answered by something else', () => new Response('{}', { status: 404 })],
      ['reaches the EU worker but not its /updates', () => new Response('{}', { status: 404, headers: { 'X-Worker-Source': 'capgo_plugin-eu-prod-1.0.0' } })],
    ])('removes the route by itself after three test requests when the path %s', async (_name, broken) => {
      const { state, options } = zone((_count, routed) => routed ? broken() : healthy())
      await expect(guardNearRoute(true, options)).rejects.toThrow('The route was deleted')
      expect(state).toEqual({ routed: false, probes: 3, changes: ['POST', 'DELETE'] })
    })

    it('keeps a route when the EU worker limits the test requests', async () => {
      const { state, options } = zone(() => new Response('{}', { status: 429, headers: { 'X-Worker-Source': 'capgo_plugin-eu-prod-1.0.0' } }))
      await guardNearRoute(true, options)
      expect(state).toEqual({ routed: true, probes: 60, changes: ['POST'] })
    })

    it('removes a route that only fails now and then', async () => {
      const { state, options } = zone(count => count % 10 === 0 ? new Response('', { status: 500 }) : healthy())
      await expect(guardNearRoute(true, options)).rejects.toThrow('3 of 30')
      expect(state.routed).toBe(false)
    })

    it('removes a route whose creation was not confirmed', async () => {
      const { state, options } = zone(healthy, { addFails: true })
      await expect(guardNearRoute(true, options)).rejects.toThrow('timed out. The route was deleted')
      expect(state).toMatchObject({ routed: false, probes: 0 })
    })

    it('after a release, removes a route it broke and never adds one', async () => {
      const broken = zone((_count, routed) => routed ? new Response('', { status: 500 }) : healthy(), { routed: true })
      await expect(guardNearRoute(false, broken.options)).rejects.toThrow('The route was deleted')
      expect(broken.state.changes).toEqual(['DELETE'])
      const unused = zone(healthy)
      await guardNearRoute(false, unused.options)
      expect(unused.state).toEqual({ routed: false, probes: 60, changes: [] })
    })

    it('uses a request the snippet never answers itself', async () => {
      const cache = { match: vi.fn(), put: vi.fn() }
      const forward = vi.fn(async (_request: Request) => healthy())
      vi.stubGlobal('caches', { default: cache, open: async () => cache })
      vi.stubGlobal('fetch', forward)
      try {
        const { default: snippet } = await import('../cloudflare_workers/snippet/index.js')
        const response = await snippet.fetch(new Request('https://plugin.capgo.app/updates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }))
        expect(response.status).toBe(400)
        expect(response.headers.get('X-Worker-Source')).toBe('capgo_plugin-eu-prod-1.0.0')
        expect(forward).toHaveBeenCalledOnce()
        expect(forward.mock.calls[0]![0].url).toBe('https://plugin.capgo.app/updates')
        expect(cache.match).not.toHaveBeenCalled()
      }
      finally {
        vi.unstubAllGlobals()
      }
    })
  })
})
