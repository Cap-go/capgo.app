import type { Context } from 'hono'
import { beforeEach, expect, it, vi } from 'vitest'
import { app } from '../supabase/functions/_backend/public/build/index.ts'

const mocks = vi.hoisted(() => ({ logs: vi.fn(), status: vi.fn() }))
vi.mock('../supabase/functions/_backend/public/build/logs.ts', () => ({ streamBuildLogs: (...args: unknown[]) => mocks.logs(...args) }))
vi.mock('../supabase/functions/_backend/public/build/status.ts', () => ({ getBuildStatus: (...args: unknown[]) => mocks.status(...args) }))
vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', async original => ({
  ...await original<typeof import('../supabase/functions/_backend/utils/hono_middleware.ts')>(),
  middlewareKey: () => async (c: Context, next: () => Promise<void>) => {
    c.set('apikey', { key: 'example-key', user_id: 'example-user' })
    await next()
  },
}))

beforeEach(() => {
  mocks.logs.mockReset()
  mocks.status.mockReset()
})
it('production log route forwards snapshot=true as a JSON read', async () => {
  mocks.logs.mockResolvedValue(Response.json({ logs: 'building', cursor: 1 }))
  const result = await app.request('http://local/logs/example-job?app_id=com.example.app&snapshot=true')
  expect(result.status).toBe(200)
  expect(result.headers.get('content-type')).toContain('application/json')
  expect(await result.json()).toMatchObject({ cursor: 1 })
  expect(mocks.logs).toHaveBeenCalledWith(expect.anything(), 'example-job', 'com.example.app', expect.objectContaining({ key: 'example-key' }), true)
})
it('production log route preserves legacy streaming without snapshot=true', async () => {
  mocks.logs.mockResolvedValue(new Response('data: building\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  const result = await app.request('http://local/logs/example-job?app_id=com.example.app')
  expect(result.headers.get('content-type')).toBe('text/event-stream')
  expect(mocks.logs.mock.calls[0][4]).toBe(false)
})
it('status, logs, start, and cancel routes return 400 instead of 500 when required params are missing', async () => {
  for (const query of ['job_id=example-job', 'app_id=com.example.app']) {
    const result = await app.request(`http://local/status?${query}`)
    expect(result.status).toBe(400)
  }
  expect((await app.request('http://local/logs/example-job')).status).toBe(400)
  expect((await app.request('http://local/start/example-job', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)
  expect((await app.request('http://local/cancel/example-job', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)
  expect(mocks.status).not.toHaveBeenCalled()
})
