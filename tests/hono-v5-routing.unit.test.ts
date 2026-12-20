import { Hono } from 'hono/tiny'
import { describe, expect, it } from 'vitest'
import { createHono as createPluginHono } from '../supabase/functions/_backend/plugin_runtime/utils/hono.ts'
import { convertQueryToBody } from '../supabase/functions/_backend/plugin_runtime/utils/plugin_parser.ts'
import { createHono } from '../supabase/functions/_backend/utils/hono.ts'

describe('hono v5 routing compatibility', () => {
  it('matches mounted sub-app routes with and without trailing slash in backend createHono', async () => {
    const root = createHono('api', '0.0.0')
    const sub = new Hono()
    sub.get('/', c => c.json({ ok: true }))
    root.route('/app', sub)

    for (const path of ['/app', '/app/']) {
      const response = await root.fetch(new Request(`https://api.capgo.app${path}`))
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })
    }
  })

  it('matches mounted sub-app routes with and without trailing slash in plugin_runtime createHono', async () => {
    const root = createPluginHono('plugin', '0.0.0')
    const sub = new Hono()
    sub.post('/', c => c.json({ ok: true }))
    root.route('/updates', sub)

    for (const path of ['/updates', '/updates/']) {
      const response = await root.fetch(new Request(`https://plugin.capgo.app${path}`, { method: 'POST' }))
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })
    }
  })

  it('accepts Record<string, string | undefined> from Hono v5 c.req.query() in convertQueryToBody', () => {
    const query: Record<string, string | undefined> = {
      app_id: 'com.example.app',
      device_id: 'DEVICE-1',
      platform: 'ios',
      channel: undefined,
    }
    const body = convertQueryToBody(query)
    expect(body.app_id).toBe('com.example.app')
    expect(body.device_id).toBe('device-1')
    expect(body.channel).toBeUndefined()
    expect(body.is_emulator).toBe(false)
    expect(body.is_prod).toBe(true)
  })
})
