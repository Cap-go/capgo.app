import type { McpApiRequest, McpToolContext } from '../supabase/functions/_backend/mcp/tools.ts'
import { describe, expect, it } from 'vitest'
import { aliasSnakeCaseArguments, snakeToCamel } from '../supabase/functions/_backend/mcp/argument_aliases.ts'
import { handleJsonRpcMessage } from '../supabase/functions/_backend/mcp/protocol.ts'

function fakeContext() {
  const calls: McpApiRequest[] = []
  const ctx: McpToolContext = {
    call: async (request) => {
      calls.push(request)
      return { ok: true, status: 200, data: [] }
    },
    caller: { userId: '00000000-0000-0000-0000-000000000001', apikeyId: 42, apikeyName: 'MCP · Test', apikeyExpiresAt: null },
  }
  return { ctx, calls }
}

describe('snake_case tool argument aliases', () => {
  it.concurrent('converts snake_case to camelCase', () => {
    expect(snakeToCamel('app_id')).toBe('appId')
    expect(snakeToCamel('disable_auto_update_under_native')).toBe('disableAutoUpdateUnderNative')
    expect(snakeToCamel('appId')).toBe('appId')
  })

  it.concurrent('renames only keys whose camelCase spelling is declared', () => {
    const schema = {
      type: 'object',
      properties: {
        appId: { type: 'string' },
        job_id: { type: 'string' },
        target: { type: 'object', properties: { externalId: { type: 'string' } } },
        items: { type: 'array', items: { anyOf: [{ $ref: '#/$defs/item' }, { type: 'null' }] } },
        metadata: { type: 'object', additionalProperties: { type: 'string' } },
      },
      $defs: { item: { type: 'object', properties: { versionName: { type: 'string' } } } },
    }
    expect(aliasSnakeCaseArguments({
      app_id: 'com.example.app',
      job_id: 'job-1',
      target: { external_id: 'user-1' },
      items: [{ version_name: '1.0.0' }, null],
      metadata: { some_key: 'kept' },
      unknown_key: 1,
    }, schema)).toEqual({
      appId: 'com.example.app',
      job_id: 'job-1',
      target: { externalId: 'user-1' },
      items: [{ versionName: '1.0.0' }, null],
      metadata: { some_key: 'kept' },
      unknown_key: 1,
    })
  })

  it.concurrent('converts in linear time and keeps underscore runs without a following letter', () => {
    expect(snakeToCamel('a__b')).toBe('aB')
    expect(snakeToCamel('trailing_')).toBe('trailing_')
    expect(snakeToCamel('_A_b')).toBe('_AB')
    const started = performance.now()
    snakeToCamel('_'.repeat(200_000))
    expect(performance.now() - started).toBeLessThan(500)
  })

  it.concurrent('never lets a __proto__ argument change the result prototype', () => {
    const schema = { type: 'object', properties: { appId: { type: 'string' } } }
    const args = JSON.parse('{"app_id":"com.example.app","__proto__":{"polluted":true},"constructor":"x"}') as Record<string, unknown>
    const aliased = aliasSnakeCaseArguments(args, schema) as Record<string, unknown>
    expect(Object.getPrototypeOf(aliased)).toBe(Object.prototype)
    expect(aliased.polluted).toBeUndefined()
    expect(Object.hasOwn(aliased, '__proto__')).toBe(true)
    expect(aliased.appId).toBe('com.example.app')
    expect(aliased.constructor).toBe('x')
  })

  it.concurrent('keeps the camelCase value when both spellings are sent', () => {
    const schema = { type: 'object', properties: { appId: { type: 'string' } } }
    expect(aliasSnakeCaseArguments({ appId: 'camel', app_id: 'snake' }, schema)).toEqual({ appId: 'camel', app_id: 'snake' })
  })

  it.concurrent('accepts snake_case arguments on real tool calls', async () => {
    const { ctx, calls } = fakeContext()
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'capgo_list_bundles', arguments: { app_id: 'com.example.app', page: 1, llm_model: 'claude' } },
    }, ctx)
    expect(response?.result).not.toHaveProperty('isError')
    expect(calls).toEqual([{ method: 'GET', path: '/bundle', query: { app_id: 'com.example.app', page: 1, fields: 'summary' } }])
  })

  it.concurrent('accepts snake_case for multi-word camelCase properties', async () => {
    const { ctx, calls } = fakeContext()
    await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'capgo_update_channel', arguments: { app_id: 'com.example.app', channel: 'production', disable_auto_update: 'none' } },
    }, ctx)
    expect(calls).toEqual([{ method: 'POST', path: '/channel', body: { app_id: 'com.example.app', channel: 'production', disableAutoUpdate: 'none' } }])
  })
})
