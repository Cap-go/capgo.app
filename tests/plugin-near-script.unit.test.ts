import { describe, expect, it, vi } from 'vitest'
import { checkPassThrough, planNearCommand, setNearRoute } from '../scripts/plugin-near.ts'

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
})
