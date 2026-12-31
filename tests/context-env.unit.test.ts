import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import * as plugin from '../backend/functions/_backend/plugin_runtime/utils/utils.ts'
import * as backend from '../backend/functions/_backend/utils/utils.ts'

vi.mock('hono/adapter', async importOriginal => ({
  ...(await importOriginal<typeof import('hono/adapter')>()),
  getRuntimeKey: () => 'workerd',
}))

describe.each([['backend', backend], ['plugin', plugin]] as const)('%s Worker bindings', (_, utils) => {
  it('reads the current bindings across overlapping requests', async () => {
    const app = new Hono<{ Bindings: { TEST_VALUE?: string } }>()
    app.get('/', async (c) => {
      const present = utils.existInEnv(c, 'TEST_VALUE')
      await Promise.resolve()
      const value = utils.getEnv(c, 'TEST_VALUE')
      c.env.TEST_VALUE = 'changed'
      return c.json([present, value, utils.getEnv(c, 'TEST_VALUE')])
    })

    const results = await Promise.all(['first', 'second', '', undefined].map(async (value) => {
      const response = await app.request('/', {}, { TEST_VALUE: value })
      return response.json()
    }))
    expect(results).toEqual([
      [true, 'first', 'changed'],
      [true, 'second', 'changed'],
      [true, '', 'changed'],
      [false, '', 'changed'],
    ])
  })
})
