import type { Context, Next } from 'hono'
import { afterEach, expect, it, vi } from 'vitest'
import { app as dashboard } from '../backend/functions/_backend/private/simulator.ts'
import { app as build } from '../backend/functions/_backend/public/build/index.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const id = '11111111-1111-4111-8111-111111111111'
const appId = 'com.example.simulator'
const host = 'https://sim.example.test'
const session = `${host}/s/${id}/`
let storedUrl: unknown

vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: Context, next: Next) => {
    c.set('auth', { authType: 'jwt', userId: 'user', jwt: 'test' })
    await next()
  },
}))
vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/hono_middleware.ts')>(),
  middlewareKey: () => async (c: Context, next: Next) => {
    c.set('apikey', { key: 'example-key', user_id: 'user' })
    await next()
  },
}))
vi.mock('../backend/functions/_backend/public/build/request.ts', () => ({
  ensureBuildPermission: vi.fn(),
  ensureBuildTimePlanAllowed: vi.fn(),
  getBuildOwnerOrg: () => '22222222-2222-4222-8222-222222222222',
}))
vi.mock('../backend/functions/_backend/public/build/concurrency.ts', () => ({
  reserveSimulatorSlot: () => ({ id }),
  expireSimulatorSessions: vi.fn(),
}))
vi.mock('../backend/functions/_backend/public/build/outputs.ts', () => ({
  savedOutputsForJobs: () => ({ saved: { kind: 'ios_ipa', url: 'https://files.example.test/saved.ipa' } }),
}))
vi.mock('../backend/functions/_backend/public/build/simulator_host.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/public/build/simulator_host.ts')>(),
  simulatorConfig: () => ({ origin: host, accessKey: 'example-key' }),
  withSimulatorWrite: (_c: Context, run: (pg: unknown) => unknown) => run(mockPgClient((_sql, params) => {
    storedUrl = params?.[1]
    return { rows: [{ id }] }
  })),
  withSimulatorRead: (_c: Context, run: (pg: unknown) => unknown) => run(mockPgClient((sql) => {
    if (sql.includes('build_requests'))
      return { rows: [] }
    if (sql.includes('emulator_id'))
      return { rows: [{ id, app_id: appId, platform: 'ios', status: 'in-progress', url: storedUrl, emulator_id: id }] }
    return { rows: [{ id, platform: 'ios', status: 'in-progress', url: storedUrl }] }
  })),
}))

afterEach(() => {
  storedUrl = undefined
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each([
  { source: 'dashboard', platform: 'ios', input: {}, expected: 'browser', url: `${session}?renderMode=browser` },
  { source: 'dashboard', platform: 'ios', input: { build_job_id: 'saved' }, expected: 'browser', url: `${host}/s/${id}?renderMode=browser` },
  { source: 'dashboard', platform: 'ios', input: { renderMode: 'cloud' }, expected: 'cloud', url: session },
  // A host can fall back to its plain viewer URL even when the dashboard requests Browser GPU.
  { source: 'dashboard', platform: 'ios', input: { renderMode: 'browser' }, expected: 'browser', url: session },
  { source: 'dashboard', platform: 'android', input: {}, expected: undefined, url: session },
  { source: 'API', platform: 'ios', input: {}, expected: undefined, url: session },
])('$source $platform start with $input requests $expected and preserves the viewer URL', async ({ source, platform, input, expected, url }) => {
  vi.stubEnv('STRIPE_SECRET_KEY', '')
  const fetchMock = vi.fn(async (target: string, _init?: RequestInit) => {
    if (target === `${host}/v2/device-run-sessions`)
      return Response.json({ data: { id, url } })
    if (target === 'https://files.example.test/saved.ipa')
      return new Response('ipa')
    return Response.json({})
  })
  vi.stubGlobal('fetch', fetchMock)
  const request = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, platform, ...input }),
  }
  const response = await (source === 'dashboard' ? dashboard.request('/', request) : build.request('/simulator', request))
  expect(response.status).toBe(200)
  const created = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
  expect(created.renderMode).toBe(expected)
  expect(await response.json()).toMatchObject({ data: { id, url, platform, install_error: null } })
  expect(storedUrl).toBe(url)
  if (platform === 'ios')
    expect(fetchMock).toHaveBeenCalledWith(`${session}api/status`, expect.anything())
  if ('build_job_id' in input)
    expect(fetchMock).toHaveBeenCalledWith(`${session}api/install`, expect.objectContaining({ method: 'POST' }))
  if (source === 'dashboard' && platform === 'ios') {
    const read = await dashboard.request(`/${id}?app_id=${appId}`)
    expect(await read.json()).toMatchObject({ data: { id, url } })
    const list = await dashboard.request(`/?app_id=${appId}`)
    expect(await list.json()).toMatchObject({ data: [{ id, url }] })
  }
})
