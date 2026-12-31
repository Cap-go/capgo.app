import { Hono } from 'hono'
import { beforeEach, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'
import { get } from '../backend/functions/_backend/public/device/get.ts'

const { query, readDevices } = vi.hoisted(() => ({ query: vi.fn(), readDevices: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission: async () => true }))
vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({ readDevices }))
vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: async () => ({ connect: async () => mockPgClient(query) }),
  closeClient: () => {},
}))

const appId = 'com.example.device'
const router = new Hono()
router.get('/device', c => get(c, { app_id: appId, device_id: c.req.query('device_id') }, { key: 'fixture' } as never))

beforeEach(() => {
  query.mockReset()
})

it('only reads id and name for this app, batching unique names then unresolved ids', async () => {
  const data = [
    { device_id: 'a', version_name: '1.0.0' },
    { device_id: 'b', version_name: '1.0.0', version: 11 },
    { device_id: 'c', version_name: 'unknown', version: 22 },
    { device_id: 'd', version_name: null },
  ]
  readDevices.mockResolvedValueOnce({ data, nextCursor: 'next', hasMore: true })
  query.mockImplementation((sql: string) => {
    if (sql.includes('"name" = ANY'))
      return { rows: [{ id: 11n, name: '1.0.0' }] }
    return { rows: [] }
  })
  const response = await router.request('/device')
  expect(await response.json()).toEqual({
    data: [{ ...data[0], version: 11 }, ...data.slice(1)],
    nextCursor: 'next',
    hasMore: true,
  })
  const versions = query.mock.calls.filter(([sql]) => sql.includes('FROM public.app_versions'))
  expect(versions).toHaveLength(2)
  for (const [sql, params] of versions) {
    expect(sql).toMatch(/SELECT id, name\s+FROM public\.app_versions\s+WHERE app_id = \$1\s*\) reylo_query/)
    expect(params[0]).toBe(appId)
  }
  expect(versions[0][0]).toContain('"name" = ANY($2)')
  expect(versions[0][1][1]).toEqual(['1.0.0', 'unknown'])
  expect(versions[1][0]).toContain('"id" = ANY($2)')
  expect(versions[1][1][1]).toEqual([22])
})

it('returns a numeric version for a single device matched by name', async () => {
  const device = { device_id: 'a', version_name: '1.0.0' }
  readDevices.mockResolvedValueOnce({ data: [device], hasMore: false })
  query.mockImplementation((sql: string) => {
    if (sql.includes('FROM public.app_versions'))
      return { rows: [{ id: 11n, name: '1.0.0' }] }
    return { rows: [] }
  })

  const response = await router.request('/device?device_id=a')
  expect(await response.json()).toEqual({ ...device, version: 11 })
})

it('matches a version returned by ID to its name when the name lookup fails', async () => {
  const data = [
    { device_id: 'a', version_name: '2.0.0' },
    { device_id: 'b', version_name: null, version: 22 },
    { device_id: 'c', version_name: 'unknown' },
  ]
  readDevices.mockResolvedValueOnce({ data, hasMore: false })
  query.mockImplementation((sql: string) => {
    if (sql.includes('"name" = ANY'))
      throw new Error('name lookup failed')
    if (sql.includes('"id" = ANY'))
      return { rows: [{ id: 22n, name: '2.0.0' }] }
    return { rows: [] }
  })

  const response = await router.request('/device')
  expect(query).toHaveBeenCalledWith(expect.stringContaining('"id" = ANY($2)'), [appId, [22]])
  expect(await response.json()).toEqual({
    data: [{ ...data[0], version: 22 }, data[1], data[2]],
    hasMore: false,
  })
})

it('still returns the channel if a single-device version lookup fails', async () => {
  const device = { device_id: 'a', version_name: '1.0.0' }
  readDevices.mockResolvedValueOnce({ data: [device], hasMore: false })
  query.mockImplementation((sql: string) => {
    if (sql.includes('FROM public.app_versions'))
      throw new Error('connection dropped')
    if (sql.includes('FROM public.channel_devices'))
      return { rows: [{ channel_id: 1n, channel_name: 'beta' }] }
    return { rows: [] }
  })
  const response = await router.request('/device?device_id=a')
  expect(await response.json()).toEqual({ ...device, channel: 'beta' })
  expect(query).toHaveBeenCalledWith(
    expect.stringMatching(/SELECT id, name\s+FROM public\.app_versions\s+WHERE app_id = \$1\s*\) reylo_query where \(reylo_query\."name" = \$2\) limit \$3/),
    [appId, '1.0.0', 2],
  )
  expect(query).toHaveBeenCalledWith('ROLLBACK', undefined)
})
