import { beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../supabase/functions/_backend/plugin_runtime/private/latency.ts'

const pg = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  selectOne: vi.fn(),
  closeClient: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/utils/pg.ts', () => pg)
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/logging.ts', () => ({ cloudlog: vi.fn() }))

const closed = new TypeError('This socket has been closed.')
const onError = vi.fn((_error: Error) => new Response(null, { status: 500 }))
app.onError(onError)

describe('plugin latency probe', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    pg.getPgClient.mockResolvedValueOnce('first').mockResolvedValueOnce('second')
    pg.selectOne.mockResolvedValue({ rows: [{}] })
  })

  it('uses one read-only client for a healthy probe', async () => {
    expect((await app.request('/')).status).toBe(200)
    expect(pg.getPgClient).toHaveBeenCalledExactlyOnceWith(expect.anything(), true)
    expect(pg.selectOne.mock.calls).toEqual([['first']])
    expect(pg.closeClient).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'first')
  })

  it('reconnects once after a closed socket during the query', async () => {
    pg.selectOne.mockRejectedValueOnce(closed)
    const response = await app.request('/')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(pg.getPgClient.mock.calls.map(call => call[1])).toEqual([true, true])
    expect(pg.selectOne.mock.calls).toEqual([['first'], ['second']])
    expect(pg.closeClient.mock.calls.map(call => call[1])).toEqual(['first', 'second'])
    expect(pg.closeClient.mock.invocationCallOrder[0]).toBeLessThan(pg.getPgClient.mock.invocationCallOrder[1])
  })

  it('also recovers when the socket closes during connect', async () => {
    pg.getPgClient.mockReset().mockRejectedValueOnce(closed).mockResolvedValueOnce('second')
    expect((await app.request('/')).status).toBe(200)
    expect(pg.selectOne.mock.calls).toEqual([['second']])
    expect(pg.closeClient).toHaveBeenCalledTimes(1)
  })

  it.each([
    [closed, 2],
    [new TypeError('unrelated failure'), 1],
  ] as const)('propagates %s after %i attempt(s)', async (error, attempts) => {
    pg.selectOne.mockRejectedValue(error)
    expect((await app.request('/')).status).toBe(500)
    expect(onError.mock.calls[0]?.[0]).toBe(error)
    expect(pg.getPgClient).toHaveBeenCalledTimes(attempts)
    expect(pg.closeClient).toHaveBeenCalledTimes(attempts)
  })
})
