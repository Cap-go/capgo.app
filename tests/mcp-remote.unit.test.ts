import type { McpApiRequest, McpToolContext } from '../supabase/functions/_backend/mcp/tools.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import apiWorker from '../cloudflare_workers/api/index.ts'
import {
  base64UrlEncode,
  buildRedirectUrl,
  decryptWithCode,
  encryptWithCode,
  getPinnedClientMetadata,
  isAllowedRedirectUri,
  isClientIdMetadataUrl,
  randomToken,
  redirectUriMatches,
  sanitizeClientName,
  verifyPkceS256,
} from '../supabase/functions/_backend/mcp/oauth_utils.ts'
import { hostedMcpToolEvent, MAX_BODY_BYTES as MCP_MAX_BODY_BYTES } from '../supabase/functions/_backend/mcp/index.ts'
import { readBodyWithinBytes } from '../supabase/functions/_backend/utils/body_limit.ts'
import { LATEST_LEGACY_PROTOCOL_VERSION } from '../supabase/functions/_backend/mcp/metadata.ts'
import { handleJsonRpcMessage, LATEST_PROTOCOL_VERSION, listTools, SERVER_INSTRUCTIONS } from '../supabase/functions/_backend/mcp/protocol.ts'
import { MCP_TOOLS } from '../supabase/functions/_backend/mcp/tools.ts'
import * as buildStatus from '../supabase/functions/_backend/public/build/status.ts'

function fakeContext(response: unknown = { ok: true }) {
  const calls: McpApiRequest[] = []
  const ctx: McpToolContext = {
    call: async (request) => {
      calls.push(request)
      return { ok: true, status: 200, data: response }
    },
    caller: { userId: '00000000-0000-0000-0000-000000000001', apikeyId: 42, apikeyName: 'MCP · Test', apikeyExpiresAt: null },
  }
  return { ctx, calls }
}

describe('hosted MCP discovery', () => {
  it.concurrent('serves RFC 9728 protected resource metadata', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/.well-known/oauth-protected-resource/mcp'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      resource: 'https://api.capgo.app/mcp',
      authorization_servers: ['https://api.capgo.app'],
      bearer_methods_supported: ['header'],
    })
  })

  it.concurrent('serves RFC 8414 authorization server metadata with PKCE, DCR and CIMD', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/.well-known/oauth-authorization-server'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      issuer: 'https://api.capgo.app',
      authorization_endpoint: 'https://api.capgo.app/mcp/oauth/authorize',
      token_endpoint: 'https://api.capgo.app/mcp/oauth/token',
      registration_endpoint: 'https://api.capgo.app/mcp/oauth/register',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    })
  })

  it.concurrent('exposes the same metadata at /mcp/oauth/metadata', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/mcp/oauth/metadata'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ issuer: 'https://api.capgo.app' })
  })

  it.concurrent('allows browser-based MCP clients through CORS', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/mcp', {
      method: 'OPTIONS',
      headers: {
        'origin': 'https://lovable.dev',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type,mcp-protocol-version',
      },
    }))
    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
  })
})

describe('hosted MCP transport', () => {
  it.concurrent('asks unauthenticated clients to start OAuth with a WWW-Authenticate challenge', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION } }),
    }))
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata="https://api.capgo.app/.well-known/oauth-protected-resource/mcp"')
  })

  it.concurrent('rejects GET because the server is stateless', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/mcp', { headers: { accept: 'text/event-stream' } }))
    expect(response.status).toBe(405)
  })
})

describe('hosted MCP protocol', () => {
  it.concurrent('negotiates the protocol version on initialize', async () => {
    const { ctx } = fakeContext()
    const latest = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, ctx)
    expect(latest?.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false }, events: { list: true, subscribe: true, unsubscribe: true } },
      serverInfo: {
        name: 'app.capgo/capgo',
        title: 'Capgo',
        version: expect.any(String),
        websiteUrl: 'https://capgo.app',
        description: expect.stringContaining('upload and deploy live update bundles'),
        icons: [{ src: 'https://capgo.app/favicon.svg', mimeType: 'image/svg+xml', sizes: ['any'] }],
      },
      instructions: expect.stringContaining('Start with capgo_whoami and capgo_list_apps'),
    })
    const unknown = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, ctx)
    expect(unknown?.result).toMatchObject({ protocolVersion: LATEST_LEGACY_PROTOCOL_VERSION })
  })

  it.concurrent('does not answer notifications', async () => {
    const { ctx } = fakeContext()
    await expect(handleJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)).resolves.toBeNull()
  })

  it.concurrent('returns method not found for unknown methods', async () => {
    const { ctx } = fakeContext()
    const response = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'sampling/createMessage' }, ctx)
    expect(response?.error?.code).toBe(-32601)
  })

  it.concurrent('lists every tool with a JSON object schema and annotations', () => {
    const tools = listTools() as Array<{ name: string, inputSchema: { type: string }, annotations: Record<string, unknown> }>
    expect(tools.length).toBe(MCP_TOOLS.length)
    expect(tools.length).toBeGreaterThan(40)
    const names = new Set<string>()
    for (const tool of tools) {
      expect(tool.name).toMatch(/^capgo_[a-z_]{2,58}$/)
      expect(names.has(tool.name)).toBe(false)
      names.add(tool.name)
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.inputSchema).not.toHaveProperty('$schema')
      expect(typeof tool.annotations.readOnlyHint).toBe('boolean')
      expect(typeof tool.annotations.destructiveHint).toBe('boolean')
      expect(typeof tool.annotations.idempotentHint).toBe('boolean')
      expect(typeof tool.annotations.openWorldHint).toBe('boolean')
      const title = tool.annotations.title
      expect(typeof title).toBe('string')
      expect((title as string).length).toBeGreaterThan(0)
    }
  })

  it.concurrent('never marks state-writing tools as read-only', () => {
    for (const tool of MCP_TOOLS) {
      const { readOnlyHint, destructiveHint, idempotentHint } = tool.annotations
      if (destructiveHint || idempotentHint === false)
        expect(readOnlyHint, tool.name).toBe(false)
    }
  })

  it.concurrent('gives every non-read-only tool an explicit destructiveHint', () => {
    for (const tool of MCP_TOOLS) {
      if (tool.annotations.readOnlyHint === true)
        continue
      expect(Object.hasOwn(tool.annotations, 'destructiveHint'), tool.name).toBe(true)
      expect(typeof tool.annotations.destructiveHint, tool.name).toBe('boolean')
    }
  })

  it.concurrent('marks tools that run commands, push, send, start billable work or change access as destructive', () => {
    const byName = new Map(MCP_TOOLS.map(tool => [tool.name, tool]))
    const destructive = [
      'capgo_invite_organization_member', // grants organization access and emails the invitee
      'capgo_start_build', // starts billable build minutes and may submit to the stores
      'capgo_start_simulator', // starts billable simulator time
      'capgo_simulator_command', // taps and opens apps on a running device
      'capgo_start_terminal', // starts billable terminal minutes with the caller's API key inside
      'capgo_terminal_run_command', // runs arbitrary shell commands
      'capgo_terminal_git_push', // commits and pushes to the saved GitHub repository
      'capgo_terminal_git_pull', // checks out or merges remote commits over the workspace
      'capgo_get_ios_device_registration_link', // lets a device register on the Apple developer account
      'capgo_get_build_install_link', // shares a download link to a native build
      'capgo_add_webhook', // starts sending organization events to an outside URL
      'capgo_test_webhook', // sends a request to an outside URL
      'capgo_retry_webhook_delivery', // re-sends an event payload to an outside URL
      'capgo_subscribe_events', // starts sending MCP events to an outside URL
      'capgo_send_notification', // sends a push notification to real users
    ]
    for (const name of destructive)
      expect(byName.get(name)?.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    const additive = [
      'capgo_add_organization',
      'capgo_add_app',
      'capgo_create_demo_app',
      'capgo_create_bundle_from_url',
      'capgo_request_build',
      'capgo_get_build_upload_url',
      'capgo_setup_android_signing',
    ]
    for (const name of additive)
      expect(byName.get(name)?.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })

  it.concurrent('keeps agent-facing metadata within the Claude Code UTF-8 byte limit', () => {
    const encoder = new TextEncoder()
    expect(encoder.encode(SERVER_INSTRUCTIONS).byteLength, 'server instructions').toBeLessThanOrEqual(2048)
    for (const tool of MCP_TOOLS)
      expect(encoder.encode(tool.description).byteLength, tool.name).toBeLessThanOrEqual(2048)
  })

  it.concurrent('uses delta terms, never the deprecated partial ones, in hosted and local MCP tools', () => {
    const deprecated = /partial/i
    expect(JSON.stringify(listTools())).not.toMatch(deprecated)
    for (const file of ['cli/src/mcp/tool-schemas.ts', 'cli/src/mcp/server.ts']) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replaceAll(/\bPartial</g, '')
      expect(source, file).not.toMatch(deprecated)
    }
  })

  it.concurrent('annotates OpenAI-reviewed upload and build tools accurately', () => {
    const byName = new Map(MCP_TOOLS.map(tool => [tool.name, tool]))
    expect(byName.get('capgo_prepare_bundle_upload')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
      idempotentHint: false,
    })
    expect(byName.get('capgo_get_build_status')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    })
    expect(byName.get('capgo_prepare_build_credentials_upload')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
      idempotentHint: false,
    })
  })

  it.concurrent('polls build status in-process without HTTP persist', async () => {
    const calls: McpApiRequest[] = []
    const hono = {
      get: (key: string) => key === 'requestId' ? 'req-mcp-build-status' : undefined,
      req: { header: () => undefined },
    } as any
    const apikeyRow = { key: 'test-key', user_id: '00000000-0000-0000-0000-000000000001' } as any
    const spy = vi.spyOn(buildStatus, 'getBuildStatus').mockResolvedValue(
      new Response(JSON.stringify({ job_id: 'job-1', status: 'running', persisted: false }), { status: 200 }),
    )
    const ctx: McpToolContext = {
      call: async (request) => {
        calls.push(request)
        return { ok: true, status: 200, data: {} }
      },
      caller: { userId: '00000000-0000-0000-0000-000000000001', apikeyId: 42, apikeyName: 'MCP · Test', apikeyExpiresAt: null },
      hono,
      apikeyRow,
    }
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 50,
      method: 'tools/call',
      params: { name: 'capgo_get_build_status', arguments: { appId: 'com.example.app', job_id: 'job-9' } },
    }, ctx)
    if (!response)
      throw new Error('Build status tool did not return a JSON-RPC response')
    const body = JSON.parse((response.result as { content: Array<{ text: string }> }).content[0].text)
    expect(response?.error).toBeUndefined()
    expect(body).toMatchObject({ job_id: 'job-1', status: 'running', persisted: false })
    expect(calls.filter(call => call.path === '/build/status')).toHaveLength(0)
    expect(spy).toHaveBeenCalledWith(
      hono,
      { job_id: 'job-9', app_id: 'com.example.app' },
      apikeyRow,
      { hostedMcpReadOnly: true },
    )
    spy.mockRestore()
  })

  it.concurrent('marks tools that reach systems outside Capgo as open-world', () => {
    const openWorld = [
      'capgo_invite_organization_member', // sends an invitation email
      'capgo_create_bundle_from_url', // devices download from a third-party URL
      'capgo_fetch_store_metadata',
      'capgo_add_webhook',
      'capgo_test_webhook',
      'capgo_retry_webhook_delivery',
      'capgo_send_notification',
      'capgo_trigger_update_check',
      'capgo_terminal_run_command',
      'capgo_terminal_git_push',
      'capgo_terminal_git_pull',
    ]
    const byName = new Map(MCP_TOOLS.map(tool => [tool.name, tool]))
    for (const name of openWorld)
      expect(byName.get(name)?.annotations.openWorldHint, name).toBe(true)
  })

  it.concurrent('marks irreversible outbound sends, shell execution and git pushes as destructive and open-world', () => {
    const destructiveOpenWorld = [
      'capgo_invite_organization_member',
      'capgo_send_notification',
      'capgo_trigger_update_check',
      'capgo_test_webhook',
      'capgo_retry_webhook_delivery',
      'capgo_terminal_run_command',
      'capgo_terminal_git_push',
      'capgo_terminal_git_pull',
    ]
    const byName = new Map(MCP_TOOLS.map(tool => [tool.name, tool]))
    for (const name of destructiveOpenWorld) {
      expect(byName.get(name)?.annotations, name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      })
    }
  })

  it.concurrent('redacts credentials, signing secrets and session tokens from MCP tool outputs', async () => {
    const unconfirmedWebhookCtx = fakeContext({})
    const unconfirmedWebhookRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 600,
      method: 'tools/call',
      params: {
        name: 'capgo_add_webhook',
        arguments: {
          orgId: '11111111-1111-4111-8111-111111111111',
          name: 'Deploy hook',
          url: 'https://example.com/hook',
          events: ['apps'],
        },
      },
    }, unconfirmedWebhookCtx.ctx)
    expect(unconfirmedWebhookRes?.result).toMatchObject({ isError: true })
    expect(JSON.stringify(unconfirmedWebhookRes)).toContain('confirm_no_signing_secret')
    expect(unconfirmedWebhookCtx.calls).toHaveLength(0)

    const webhookCtx = fakeContext({
      status: 'Webhook created',
      webhook: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Deploy hook',
        url: 'https://example.com/hook',
        secret: 'whsec_secret_never_return',
      },
    })
    const webhookRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 601,
      method: 'tools/call',
      params: {
        name: 'capgo_add_webhook',
        arguments: {
          orgId: '11111111-1111-4111-8111-111111111111',
          name: 'Deploy hook',
          url: 'https://example.com/hook',
          events: ['apps'],
          confirm_no_signing_secret: true,
        },
      },
    }, webhookCtx.ctx)
    expect(webhookCtx.calls).toEqual([{
      method: 'POST',
      path: '/webhooks',
      body: {
        orgId: '11111111-1111-4111-8111-111111111111',
        name: 'Deploy hook',
        url: 'https://example.com/hook',
        events: ['apps'],
      },
    }])
    expect(JSON.stringify(webhookRes)).not.toContain('whsec_secret_never_return')
    expect((webhookRes?.result as { structuredContent?: { data?: { webhook?: Record<string, unknown> } } }).structuredContent?.data?.webhook).not.toHaveProperty('secret')

    const buildCtx = fakeContext({
      job_id: 'job-123',
      status: 'running',
      logs_url: 'https://logs.example.com/stream',
      logs_token: 'jwt_stream_secret',
    })
    const buildRes = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 602,
      method: 'tools/call',
      params: { name: 'capgo_start_build', arguments: { appId: 'com.example.app', job_id: 'job-123' } },
    }, buildCtx.ctx)
    expect(JSON.stringify(buildRes)).not.toContain('jwt_stream_secret')
    expect((buildRes?.result as { structuredContent?: { data?: Record<string, unknown> } }).structuredContent?.data).toEqual({
      job_id: 'job-123',
      status: 'running',
    })

    const simPayload = {
      data: {
        id: '11111111-1111-4111-8111-111111111111',
        url: 'https://ios-emulator.capgo.app/s/11111111-1111-4111-8111-111111111111/',
        status: 'in-progress',
        platform: 'ios',
        kind: 'simulator',
        remoteConfig: {
          agentDeviceRemoteSessionToken: 'sim_secret_token',
          webPreviewToken: 'preview_secret_token',
        },
      },
    }
    for (const [name, args] of [
      ['capgo_start_simulator', { appId: 'com.example.app', platform: 'ios' }],
      ['capgo_get_simulator', { appId: 'com.example.app', session_id: '11111111-1111-4111-8111-111111111111' }],
    ] as const) {
      const simCtx = fakeContext(simPayload)
      const simRes = await handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 603,
        method: 'tools/call',
        params: { name, arguments: args },
      }, simCtx.ctx)
      expect(JSON.stringify(simRes), name).not.toContain('sim_secret_token')
      expect(JSON.stringify(simRes), name).not.toContain('remoteConfig')
      expect((simRes?.result as { structuredContent?: { data?: Record<string, unknown> } }).structuredContent?.data).not.toHaveProperty('remoteConfig')
    }

    const subscribeTool = (listTools() as Array<{ name: string, inputSchema: { properties?: Record<string, unknown> }, outputSchema: { properties?: Record<string, unknown> } }>)
      .find(tool => tool.name === 'capgo_subscribe_events')
    expect(subscribeTool?.inputSchema.properties).not.toHaveProperty('secret')
    expect(subscribeTool?.outputSchema.properties).not.toHaveProperty('secret')
  })

  it.concurrent('rejects blank shell commands with a clear validation message', async () => {
    const { ctx, calls } = fakeContext({})
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 604,
      method: 'tools/call',
      params: {
        name: 'capgo_terminal_run_command',
        arguments: {
          appId: 'com.example.app',
          session_id: '11111111-1111-4111-8111-111111111111',
          command: '   ',
        },
      },
    }, ctx)
    expect(response?.result).toMatchObject({ isError: true })
    expect(JSON.stringify(response)).toContain('command must not be empty')
    expect(calls).toHaveLength(0)
  })

  it.concurrent('replays tool calls as public API requests', async () => {
    const { ctx, calls } = fakeContext([{ id: 1, app_id: 'com.example.app', name: '1.0.0' }])
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'capgo_list_bundles', arguments: { appId: 'com.example.app', page: 1 } },
    }, ctx)
    expect(calls).toEqual([{ method: 'GET', path: '/bundle', query: { app_id: 'com.example.app', page: 1, fields: 'summary' } }])
    expect(response?.result).toMatchObject({ content: [{ type: 'text' }] })
    expect(response?.result).not.toHaveProperty('isError')
  })

  it.concurrent('keeps full bundle rows for single-bundle lookups', async () => {
    const { ctx, calls } = fakeContext([{ id: 1, app_id: 'com.example.app', name: '1.0.0', native_packages: [{ name: '@capacitor/camera', version: '6.0.0' }], manifest: [{ file_name: 'index.html' }] }])
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 41,
      method: 'tools/call',
      params: { name: 'capgo_list_bundles', arguments: { appId: 'com.example.app', version: '1.0.0' } },
    }, ctx)
    expect(calls).toEqual([{ method: 'GET', path: '/bundle', query: { app_id: 'com.example.app', version: '1.0.0' } }])
    if (!response)
      throw new Error('Bundle lookup tool did not return a JSON-RPC response')
    const text = (response.result as { content: { text: string }[] }).content[0].text
    expect(text).toContain('@capacitor/camera')
    expect(text).toContain('index.html')
  })

  it.concurrent('maps channel deploys to POST /channel without undefined fields', async () => {
    const { ctx, calls } = fakeContext()
    await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'capgo_update_channel', arguments: { appId: 'com.example.app', channel: 'production', version: '1.2.3' } },
    }, ctx)
    expect(calls).toEqual([{ method: 'POST', path: '/channel', body: { app_id: 'com.example.app', channel: 'production', version: '1.2.3' } }])
  })

  it.concurrent('maps settings parity tools to their public API routes', async () => {
    const { ctx, calls } = fakeContext()
    const call = (id: number, name: string, args: Record<string, unknown>) => handleJsonRpcMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, ctx)
    await call(20, 'capgo_update_app', { appId: 'com.example.app', allow_preview: true, build_timeout_seconds: 600, default_upload_channel: 'beta', device_data_collection: { country: false } })
    await call(21, 'capgo_update_channel', { appId: 'com.example.app', channel: 'production', paused: true, updatePackage: 'delta' })
    await call(22, 'capgo_delete_channel', { appId: 'com.example.app', channel: 'beta', delete_bundle: true })
    await call(23, 'capgo_update_organization', { orgId: '046a36ac-e03c-4590-9257-bd6c9dba9ee8', email_preferences: { weekly_stats: false } })
    await call(24, 'capgo_update_organization_member_role', { orgId: '046a36ac-e03c-4590-9257-bd6c9dba9ee8', email: 'member@example.com', role: 'org_admin' })
    await call(25, 'capgo_get_account', {})
    await call(26, 'capgo_update_account', { first_name: 'Ada', email_preferences: { weekly_stats: false } })
    expect(calls).toEqual([
      { method: 'PUT', path: '/app/com.example.app', body: { allow_preview: true, build_timeout_seconds: 600, default_upload_channel: 'beta', device_data_collection: { country: false } } },
      { method: 'POST', path: '/channel', body: { app_id: 'com.example.app', channel: 'production', paused: true, updatePackage: 'delta' } },
      { method: 'DELETE', path: '/channel', body: { app_id: 'com.example.app', channel: 'beta', delete_bundle: true } },
      { method: 'PUT', path: '/organization', body: { orgId: '046a36ac-e03c-4590-9257-bd6c9dba9ee8', email_preferences: { weekly_stats: false } } },
      { method: 'PUT', path: '/organization/members', body: { orgId: '046a36ac-e03c-4590-9257-bd6c9dba9ee8', email: 'member@example.com', role: 'org_admin' } },
      { method: 'GET', path: '/user' },
      { method: 'PUT', path: '/user', body: { first_name: 'Ada', email_preferences: { weekly_stats: false } } },
    ])
  })

  it.concurrent('pages organization members and bounds notification limits', async () => {
    const { ctx, calls } = fakeContext()
    const call = (id: number, name: string, args: Record<string, unknown>) => handleJsonRpcMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, ctx)
    const orgId = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
    await call(30, 'capgo_list_organization_members', { orgId, limit: 50, offset: 100 })
    expect(calls).toEqual([{ method: 'GET', path: '/organization/members', query: { orgId, limit: 50, offset: 100 } }])
    const tooMany = await call(31, 'capgo_list_organization_members', { orgId, limit: 1001 })
    const sendTooMany = await call(32, 'capgo_send_notification', { appId: 'com.example.app', target: { broadcast: true }, limit: 100_001 })
    const checkTooMany = await call(33, 'capgo_trigger_update_check', { appId: 'com.example.app', limit: 100_001 })
    expect(calls).toHaveLength(1)
    for (const response of [tooMany, sendTooMany, checkTooMany])
      expect(response?.result).toMatchObject({ isError: true })
  })

  it.concurrent('rejects build timeouts outside the API range before calling it', async () => {
    const { ctx, calls } = fakeContext()
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 27,
      method: 'tools/call',
      params: { name: 'capgo_update_app', arguments: { appId: 'com.example.app', build_timeout_seconds: 60 } },
    }, ctx)
    expect(calls).toHaveLength(0)
    expect(response?.result).toMatchObject({ isError: true })
  })

  it.concurrent('reports invalid arguments as a tool error so the model can retry', async () => {
    const { ctx, calls } = fakeContext()
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'capgo_delete_bundle', arguments: { appId: 'com.example.app' } },
    }, ctx)
    expect(calls).toHaveLength(0)
    expect(response?.result).toMatchObject({ isError: true })
  })

  it.concurrent('surfaces API errors as tool errors', async () => {
    const ctx: McpToolContext = {
      call: async () => ({ ok: false, status: 400, data: { error: 'cannot_delete_linked_version', message: 'linked' } }),
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'capgo_delete_bundle', arguments: { appId: 'com.example.app', version: '1.0.0' } },
    }, ctx)
    expect(response?.result).toMatchObject({ isError: true })
    expect(JSON.stringify(response?.result)).toContain('cannot_delete_linked_version')
  })

  it.concurrent('answers whoami from the authenticated key without an API call', async () => {
    const { ctx, calls } = fakeContext()
    const response = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'capgo_whoami' } }, ctx)
    expect(calls).toHaveLength(0)
    expect(JSON.stringify(response?.result)).toContain('MCP · Test')
  })

  it.concurrent('returns a quoted CLI upload command without embedding credentials', async () => {
    const { ctx, calls } = fakeContext({ app_id: 'com.example.app' })
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'capgo_get_upload_command', arguments: { appId: 'com.example.app', path: 'dist', channel: 'it\'s', delta: true } },
    }, ctx)
    expect(calls).toEqual([{ method: 'GET', path: '/app/com.example.app' }])
    const result = response?.result as { content: Array<{ text: string }>, isError?: boolean }
    expect(result.isError).toBeUndefined()
    const parsed = JSON.parse(result.content[0].text)
    expect(parsed.command).toBe(
      `npx @capgo/cli@latest bundle upload 'com.example.app' --path 'dist' --channel 'it'\\''s' --delta`,
    )
    expect(parsed.command).not.toContain('CAPGO_TOKEN=')
    expect(parsed).not.toHaveProperty('apikeyExpiresAt')
  })

  it.concurrent.each(['projectDir', 'cwd'])('runs a hosted upload command in the selected %s with shell-safe quoting', async (directoryOption) => {
    const { ctx } = fakeContext({ app_id: 'com.example.app' })
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0', id: 90, method: 'tools/call',
      params: { name: 'capgo_get_upload_command', arguments: { appId: 'com.example.app', [directoryOption]: '/workspace/example\'s app/apps/mobile' } },
    }, ctx)
    const result = response?.result as { content: Array<{ text: string }> }
    expect(JSON.parse(result.content[0].text).command).toBe(
      `cd '/workspace/example'\\''s app/apps/mobile' && npx @capgo/cli@latest bundle upload 'com.example.app'`,
    )
  })

  it.concurrent('rejects conflicting hosted working directories before calling the API', async () => {
    const { ctx, calls } = fakeContext({ app_id: 'com.example.app' })
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0', id: 91, method: 'tools/call',
      params: { name: 'capgo_get_upload_command', arguments: { appId: 'com.example.app', projectDir: '/workspace/first', cwd: '/workspace/second' } },
    }, ctx)
    expect(response?.result).toMatchObject({ isError: true })
    expect(JSON.stringify(response)).toContain('projectDir and cwd must select the same project')
    expect(calls).toHaveLength(0)
  })

  it.concurrent('refuses the upload command when the key cannot read the app', async () => {
    const ctx: McpToolContext = {
      call: async () => ({ ok: false, status: 404, data: { error: 'app_not_found' } }),
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'capgo_get_upload_command', arguments: { appId: 'com.example.app' } },
    }, ctx)
    expect(response?.result).toMatchObject({ isError: true })
  })
})

describe('hosted MCP app creation conflicts', () => {
  const orgId = '7b1c2d3e-4f50-4a61-8b72-9c83d4e5f601'

  function conflictContext(getApp: { ok: boolean, status: number, data: unknown }) {
    const calls: McpApiRequest[] = []
    const ctx: McpToolContext = {
      call: async (request) => {
        calls.push(request)
        if (request.method === 'POST')
          return { ok: false, status: 409, data: { error: 'app_id_already_exists', message: 'App ID already exists' } }
        return getApp
      },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    return { ctx, calls }
  }

  async function addApp(ctx: McpToolContext) {
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'capgo_add_app', arguments: { appId: 'com.example.app', name: 'Example', orgId } },
    }, ctx)
    const result = response?.result as { content: Array<{ text: string }>, isError?: boolean }
    return { result, body: JSON.parse(result.content[0].text) }
  }

  it.concurrent('reports an app already in the target organization as usable, not as an error', async () => {
    const { ctx, calls } = conflictContext({ ok: true, status: 200, data: { app_id: 'com.example.app', owner_org: orgId } })
    const { result, body } = await addApp(ctx)
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /app', 'GET /app/com.example.app'])
    expect(result.isError).toBeUndefined()
    expect(body.status).toBe('already_exists')
  })

  it.concurrent('offers solutions and alternative IDs when another account owns the app ID', async () => {
    const { ctx } = conflictContext({ ok: false, status: 404, data: { error: 'app_not_found' } })
    const { result, body } = await addApp(ctx)
    expect(result.isError).toBe(true)
    expect(body.error).toBe('app_id_already_exists')
    expect(body.suggested_app_ids).toEqual(['com.example.app.mobile', 'com.example.app.capgo', 'com.example.app.live'])
    expect(body.how_to_fix.next_steps.join(' ')).toContain('plugins.CapacitorUpdater.appId')
    expect(body.how_to_fix.next_steps.join(' ')).toContain('Transfer app ownership')
  })

  it.concurrent('explains an app ID used by another organization the caller can access', async () => {
    const { ctx } = conflictContext({ ok: true, status: 200, data: { app_id: 'com.example.app', owner_org: 'other-org' } })
    const { result, body } = await addApp(ctx)
    expect(result.isError).toBe(true)
    expect(body.owner_org).toBe('other-org')
    expect(body.suggested_app_ids.length).toBeGreaterThan(0)
  })
})

describe('hosted MCP signed-URL upload and build tools', () => {
  it.concurrent('prepares a bundle upload with the CLI packer metadata', async () => {
    const { ctx, calls } = fakeContext({ upload_token: 't' })
    await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'capgo_prepare_bundle_upload',
        arguments: { appId: 'com.example.app', version: '1.2.3', channel: ['beta', 'production'], checksum: 'abc', native_packages: [{ name: '@capacitor/camera', version: '7.0.0' }], delta: true },
      },
    }, ctx)
    expect(calls).toEqual([{
      method: 'POST',
      path: '/bundle/upload/prepare',
      body: { app_id: 'com.example.app', version: '1.2.3', channel: ['beta', 'production'], checksum: 'abc', native_packages: [{ name: '@capacitor/camera', version: '7.0.0' }], delta: true },
    }])
  })

  it.concurrent('completes a bundle upload with only the signed token', async () => {
    const { ctx, calls } = fakeContext({ version: '1.2.3' })
    await handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'capgo_complete_bundle_upload', arguments: { upload_token: 'tok' } } }, ctx)
    expect(calls).toEqual([{ method: 'POST', path: '/bundle/upload/complete', body: { upload_token: 'tok' } }])
  })

  it.concurrent('requests a build with stored credentials and returns a signed upload URL', async () => {
    const calls: McpApiRequest[] = []
    const ctx: McpToolContext = {
      call: async (request) => {
        calls.push(request)
        const data = request.path === '/build/request'
          ? { job_id: 'job-1' }
          : { job_id: 'job-1', upload_url: 'https://builder.example/builder_upload_direct_input/x', method: 'PUT', headers: { 'Content-Type': 'application/zip' }, expires_at: '2026-12-01T00:00:00Z', max_bytes: 1000000 }
        return { ok: true, status: 200, data }
      },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const response = await handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'capgo_request_build', arguments: { appId: 'com.example.app', platform: 'ios', build_options: { iosSourceDir: 'ios', iosDistribution: 'ad_hoc' } } },
    }, ctx)
    expect(calls[0]).toEqual({
      method: 'POST',
      path: '/build/request',
      body: {
        app_id: 'com.example.app',
        platform: 'ios',
        build_mode: 'release',
        build_options: { iosSourceDir: 'ios', iosDistribution: 'ad_hoc', platform: 'ios', buildMode: 'release' },
        use_stored_credentials: true,
      },
    })
    expect(calls[1]).toEqual({ method: 'POST', path: '/build/upload_url/job-1', body: { app_id: 'com.example.app' } })
    const result = response?.result as { content: Array<{ text: string }>, isError?: boolean }
    expect(result.isError).toBeUndefined()
    expect(JSON.parse(result.content[0].text)).toMatchObject({ job_id: 'job-1', upload: { method: 'PUT' } })
  })

  it.concurrent('keeps the job id when the signed build URL cannot be issued', async () => {
    const ctx: McpToolContext = {
      call: async request => request.path === '/build/request'
        ? { ok: true, status: 200, data: { job_id: 'job-2' } }
        : { ok: false, status: 503, data: { error: 'builder_error' } },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const response = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'capgo_request_build', arguments: { appId: 'com.example.app', platform: 'android' } } }, ctx)
    expect(response?.result).toMatchObject({ isError: true })
    expect(JSON.stringify(response?.result)).toContain('job-2')
  })
})

describe('hosted MCP OAuth helpers', () => {
  it.concurrent('verifies PKCE S256 challenges', async () => {
    const verifier = randomToken(48)
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    await expect(verifyPkceS256(verifier, challenge)).resolves.toBe(true)
    await expect(verifyPkceS256(randomToken(48), challenge)).resolves.toBe(false)
    await expect(verifyPkceS256('short', challenge)).resolves.toBe(false)
  })

  it.concurrent('encrypts the minted key so only the code holder can read it', async () => {
    const code = randomToken(32)
    const sealed = await encryptWithCode('ae6e7458-c46d-4c00-aa3b-153b0b8520ea', code)
    expect(sealed).not.toContain('ae6e7458')
    await expect(decryptWithCode(sealed, code)).resolves.toBe('ae6e7458-c46d-4c00-aa3b-153b0b8520ea')
    await expect(decryptWithCode(sealed, randomToken(32))).resolves.toBeNull()
  })

  it.concurrent('only accepts safe redirect URIs', () => {
    expect(isAllowedRedirectUri('https://lovable.dev/oauth/callback')).toBe(true)
    expect(isAllowedRedirectUri('http://localhost:6274/oauth/callback')).toBe(true)
    expect(isAllowedRedirectUri('http://127.0.0.1/callback')).toBe(true)
    expect(isAllowedRedirectUri('cursor://anysphere.cursor-retrieval/oauth/callback')).toBe(true)
    expect(isAllowedRedirectUri('http://evil.example/callback')).toBe(false)
    expect(isAllowedRedirectUri('javascript:alert(1)')).toBe(false)
    expect(isAllowedRedirectUri('https://lovable.dev/cb#fragment')).toBe(false)
    expect(isAllowedRedirectUri(42)).toBe(false)
  })

  it.concurrent('matches loopback redirect URIs on any port only', () => {
    expect(redirectUriMatches(['https://claude.ai/api/mcp/auth_callback'], 'https://claude.ai/api/mcp/auth_callback')).toBe(true)
    expect(redirectUriMatches(['https://claude.ai/api/mcp/auth_callback'], 'https://claude.ai/api/mcp/other')).toBe(false)
    expect(redirectUriMatches(['http://127.0.0.1:3000/cb'], 'http://127.0.0.1:53121/cb')).toBe(true)
    expect(redirectUriMatches(['http://127.0.0.1:3000/cb'], 'http://127.0.0.1:53121/other')).toBe(false)
    expect(redirectUriMatches(['https://app.example/cb'], 'https://app.example:444/cb')).toBe(false)
  })

  it.concurrent('builds redirects and sanitizes client metadata', () => {
    expect(buildRedirectUrl('https://app.example/cb?x=1', { code: 'abc', state: null, iss: 'https://api.capgo.app' }))
      .toBe('https://app.example/cb?x=1&code=abc&iss=https%3A%2F%2Fapi.capgo.app')
    expect(sanitizeClientName('  Lovable\n', 'fallback')).toBe('Lovable')
    expect(sanitizeClientName('', 'fallback')).toBe('fallback')
    expect(isClientIdMetadataUrl('https://app.example/oauth/client.json')).toBe(true)
    expect(isClientIdMetadataUrl('mcp_abc')).toBe(false)
    expect(getPinnedClientMetadata('https://chatgpt.com/oauth/client.json')?.redirect_uris)
      .toEqual(['https://chatgpt.com/connector_platform_oauth_redirect'])
    expect(getPinnedClientMetadata('https://connect.smithery.ai/.well-known/oauth-client')?.redirect_uris)
      .toEqual(['https://connect.smithery.ai/oauth/callback'])
    expect(getPinnedClientMetadata('https://mcp.so/api/mcp-servers/oauth/client-metadata')?.redirect_uris)
      .toEqual(['https://mcp.so/api/mcp-servers/oauth/callback'])
    expect(getPinnedClientMetadata('https://app.example/oauth/client.json')).toBeNull()
    expect(base64UrlEncode(new Uint8Array([251, 255]))).toBe('-_8')
  })
})

describe('hosted MCP errors always give a way out', () => {
  function failingContext(status: number, data: unknown, requestId?: string): McpToolContext {
    return {
      call: async () => ({ ok: false, status, data, requestId }),
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
  }

  async function callTool(name: string, args: Record<string, unknown>, ctx: McpToolContext) {
    const response = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx)
    return response?.result as { content: Array<{ text: string }>, isError?: boolean }
  }

  function guidanceOf(result: { content: Array<{ text: string }> }) {
    const text = result.content.map(part => part.text).join('\n')
    try {
      return (JSON.parse(text) as { how_to_fix?: { kind: string, next_steps: string[] } }).how_to_fix
    }
    catch {
      return text.includes('how_to_fix') ? { kind: 'text', next_steps: [text] } : undefined
    }
  }

  // Smallest valid value for a JSON schema, so each tool passes validation and reaches the API.
  function sampleValue(schema: Record<string, any>): unknown {
    if (schema.const !== undefined)
      return schema.const
    if (Array.isArray(schema.enum))
      return schema.enum[0]
    const options = schema.anyOf ?? schema.oneOf
    if (Array.isArray(options))
      return sampleValue(options.find((option: Record<string, any>) => option.type !== 'null') ?? options[0])
    const type = Array.isArray(schema.type) ? schema.type.find((t: string) => t !== 'null') : schema.type
    switch (type) {
      case 'string':
        if (schema.format === 'uuid')
          return '7b1c2d3e-4f50-4a61-8b72-9c83d4e5f601'
        if (schema.format === 'uri' || schema.format === 'url' || /https/.test(schema.pattern ?? ''))
          return 'https://example.com/bundle.zip'
        if (schema.format === 'email')
          return 'dev@example.com'
        return 'com.example.app'
      case 'integer':
      case 'number':
        return Math.max(1, schema.minimum ?? 1, schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1)
      case 'boolean':
        return true
      case 'array':
        return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => sampleValue(schema.items ?? { type: 'string' }))
      case 'object':
        return sampleArgs(schema)
      default:
        return 'com.example.app'
    }
  }

  function sampleArgs(schema: Record<string, any>): Record<string, unknown> {
    const args: Record<string, unknown> = {}
    for (const key of schema.required ?? [])
      args[key] = sampleValue(schema.properties?.[key] ?? {})
    return args
  }

  it.concurrent('adds how_to_fix to every error of every API-backed tool', async () => {
    const failures = [
      [400, { error: 'invalid_body', message: 'Invalid body' }],
      [401, { error: 'invalid_apikey', message: 'Invalid API key' }],
      [404, { error: 'app_not_found', message: 'App not found' }],
      [500, '<html>Internal Server Error</html>'],
    ] as const
    // Tools that answer without calling the API (whoami, docs search) are covered separately.
    const localTools = new Set([
      'capgo_whoami',
      'capgo_search_docs',
      'capgo_list_skills',
      'capgo_get_skill',
      'capgo_get_build_status',
      'capgo_list_event_types',
      'capgo_subscribe_events',
      'capgo_list_event_subscriptions',
      'capgo_unsubscribe_events',
      'capgo_plan_mobile_app',
      'capgo_recommend_plugins',
      'capgo_get_mobile_checklist',
      'capgo_check_mobile_readiness',
    ])
    const tools = (listTools() as Array<{ name: string, inputSchema: Record<string, any> }>).filter(tool => !localTools.has(tool.name))
    for (const tool of tools) {
      const args = sampleArgs(tool.inputSchema)
      for (const [status, data] of failures) {
        let apiCalls = 0
        const ctx: McpToolContext = {
          ...failingContext(status, data, 'req-1'),
          call: async () => {
            apiCalls += 1
            return { ok: false, status, data, requestId: 'req-1' }
          },
        }
        const result = await callTool(tool.name, args, ctx)
        const label = `${tool.name} → ${status}`
        expect(apiCalls, `${label} reaches the API with ${JSON.stringify(args)}`).toBeGreaterThan(0)
        expect(result.isError, label).toBe(true)
        const guidance = guidanceOf(result)
        expect(guidance, label).toBeDefined()
        expect(guidance!.next_steps.length, label).toBeGreaterThan(0)
      }
    }
  })

  it.concurrent('keeps tools that answer without the API free of guidance on success', async () => {
    const result = await callTool('capgo_whoami', {}, failingContext(500, null))
    expect(result.isError).toBeUndefined()
  })

  it.concurrent('classifies API errors and ends with a support escape hatch', async () => {
    const cases = [
      [400, 'invalid_body', 'fix_input'],
      [401, 'invalid_apikey', 'authentication'],
      [400, 'not_authorized', 'permission'],
      [404, 'app_not_found', 'not_found'],
      [409, 'version_already_exists', 'conflict'],
      [429, 'api_key_rate_limit_exceeded', 'rate_limited'],
      [400, 'need_plan_upgrade', 'plan_limit'],
      [429, 'need_plan_upgrade', 'plan_limit'],
      [400, 'org_requires_expiring_key', 'security_policy'],
      [400, 'upload_token_expired', 'expired'],
      [500, 'internal_error', 'unexpected'],
    ] as const
    for (const [status, error, kind] of cases) {
      const result = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(status, { error, message: error }, 'req-42'))
      const body = JSON.parse(result.content[0].text)
      expect(body.how_to_fix.kind, error).toBe(kind)
      expect(body.request_id).toBe('req-42')
      expect(body.how_to_fix.next_steps.join(' '), error).toContain('support@capgo.app')
    }
  })

  it.concurrent('does not mistake words containing sso for an SSO policy, and treats expired keys as authentication', async () => {
    const associated = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(404, { error: 'not_found', message: 'Associated app not found' }))
    expect(JSON.parse(associated.content[0].text).how_to_fix.kind).toBe('not_found')
    const sso = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(400, { error: 'sso_required', message: 'SSO required' }))
    expect(JSON.parse(sso.content[0].text).how_to_fix.kind).toBe('security_policy')
    const jwt = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(400, { error: 'auth_error', message: 'JWT expired' }))
    expect(JSON.parse(jwt.content[0].text).how_to_fix.kind).toBe('authentication')
  })

  it.concurrent('keeps guidance when the error body hits the result size limit', async () => {
    const huge = 'x'.repeat(150_000)
    const asJson = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(500, { error: 'internal_error', message: huge }))
    const asText = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(502, huge))
    for (const result of [asJson, asText]) {
      const text = result.content[0].text
      expect(text.length).toBeLessThanOrEqual(100_100)
      expect(text).toContain('how_to_fix')
      expect(text).toContain('support@capgo.app')
    }
  })

  it.concurrent('replaces an empty how_to_fix from the API with real guidance', async () => {
    const result = await callTool('capgo_get_app', { appId: 'com.example.app' }, failingContext(404, { error: 'app_not_found', message: 'App not found', how_to_fix: null }))
    expect(JSON.parse(result.content[0].text).how_to_fix.kind).toBe('not_found')
  })

  it.concurrent('keeps the build job steps when the upload URL error body is huge', async () => {
    const ctx: McpToolContext = {
      call: async request => request.path === '/build/request'
        ? { ok: true, status: 200, data: { job_id: 'job-7' } }
        : { ok: false, status: 500, data: { error: 'internal_error', message: 'y'.repeat(200_000) } },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const result = await callTool('capgo_request_build', { appId: 'com.example.app', platform: 'ios' }, ctx)
    const body = JSON.parse(result.content[0].text)
    expect(body.how_to_fix.next_steps.join(' ')).toContain('capgo_cancel_build (job_id job-7)')
    expect(String(body.upload_error)).toContain('(truncated)')
  })

  it.concurrent('classifies a build upload URL failure instead of calling it unexpected', async () => {
    const ctx: McpToolContext = {
      call: async request => request.path === '/build/request'
        ? { ok: true, status: 200, data: { job_id: 'job-9' } }
        : { ok: false, status: 429, data: { error: 'need_plan_upgrade', message: 'Upgrade plan to continue to build' } },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const result = await callTool('capgo_request_build', { appId: 'com.example.app', platform: 'ios' }, ctx)
    const body = JSON.parse(result.content[0].text)
    expect(body.how_to_fix.kind).toBe('plan_limit')
    expect(body.how_to_fix.next_steps.join(' ')).toContain('job-9')
    expect(body.how_to_fix.next_steps.join(' ')).toContain('capgo_cancel_build')
  })

  it.concurrent('guides the agent when a tool throws or gets invalid arguments', async () => {
    const throwing: McpToolContext = {
      call: async () => { throw new Error('socket hang up') },
      caller: { userId: 'u', apikeyId: 1, apikeyName: 'k', apikeyExpiresAt: null },
    }
    const thrown = await callTool('capgo_get_app', { appId: 'com.example.app' }, throwing)
    expect(thrown.isError).toBe(true)
    expect(guidanceOf(thrown)?.kind).toBe('unexpected')

    const invalid = await callTool('capgo_get_app', {}, throwing)
    expect(guidanceOf(invalid)?.kind).toBe('fix_input')
  })

  it.concurrent('points to tools/list for an unknown tool', async () => {
    const response = await handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capgo_nope', arguments: {} } }, failingContext(500, null))
    expect(response?.error?.message).toContain('tools/list')
  })
})

describe('hosted MCP tool analytics', () => {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capgo_list_apps' } }

  it('builds the event for a successful tool call', () => {
    const event = hostedMcpToolEvent(call, { jsonrpc: '2.0', id: 1, result: { content: [] } }, 'user-1')
    expect(event).toMatchObject({ event: 'Hosted MCP Tool Invoked', user_id: 'user-1', setPersonProperties: false })
    expect(event?.nonPersonTags).toEqual({ tool_name: 'capgo_list_apps', success: true })
  })

  it('marks tool errors and JSON-RPC errors as failures', () => {
    expect(hostedMcpToolEvent(call, { jsonrpc: '2.0', id: 1, result: { isError: true } }, 'user-1')?.nonPersonTags.success).toBe(false)
    expect(hostedMcpToolEvent(call, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad' } }, 'user-1')?.nonPersonTags.success).toBe(false)
  })

  it('ignores non-tool messages and notifications', () => {
    expect(hostedMcpToolEvent({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 1, result: {} }, 'user-1')).toBeNull()
    expect(hostedMcpToolEvent({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'capgo_list_apps' } }, null, 'user-1')).toBeNull()
  })
})

describe('hosted simulator MCP', () => {
  it('sends a tap and returns a screenshot image from a screenshot command', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111'
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_simulator_command')
    const tap = fakeContext({ data: { id: sessionId, command: 'tap', result: { x: 0.5, y: 0.2 } } })
    await tool!.run({
      appId: 'ee.forgr.capgo',
      session_id: sessionId,
      command: 'tap',
      x: 0.5,
      y: 0.2,
    }, tap.ctx)
    expect(tap.calls[0]).toMatchObject({
      method: 'POST',
      path: `/build/simulator/${sessionId}/command`,
      body: { app_id: 'ee.forgr.capgo', command: 'tap', x: 0.5, y: 0.2 },
    })
    const shot = fakeContext({
      data: {
        id: sessionId,
        command: 'screenshot',
        result: { width: 402, height: 874 },
        image_base64: 'aW1n',
        image_media_type: 'image/jpeg',
      },
    })
    const result = await tool!.run({
      appId: 'ee.forgr.capgo',
      session_id: sessionId,
      command: 'screenshot',
    }, shot.ctx)
    expect(shot.calls[0]?.body).toMatchObject({ command: 'screenshot' })
    expect(result.content[0] && 'text' in result.content[0] ? result.content[0].text : '').not.toContain('aW1n')
    expect(result.content[1]).toEqual({ type: 'image', data: 'aW1n', mimeType: 'image/jpeg' })
    expect(result.structuredContent).toEqual({ data: { id: sessionId, command: 'screenshot', result: { width: 402, height: 874 } } })
  })

  it('stops a simulator on the stop route', async () => {
    const sessionId = '11111111-1111-4111-8111-111111111111'
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_stop_simulator')
    const stop = fakeContext({ data: { id: sessionId, status: 'stopped' } })
    await tool!.run({
      appId: 'ee.forgr.capgo',
      session_id: sessionId,
    }, stop.ctx)
    expect(stop.calls[0]).toMatchObject({
      method: 'POST',
      path: `/build/simulator/${sessionId}/stop`,
      body: { app_id: 'ee.forgr.capgo' },
    })
  })
})

describe('hosted phone install MCP', () => {
  it('maps the phone install tools to their public API routes, without secrets in arguments', async () => {
    const cases = [
      { name: 'capgo_get_code_sync', input: {}, expected: { method: 'GET', path: '/build/code-sync', query: { app_id: 'ee.forgr.capgo' } } },
      { name: 'capgo_setup_ios_signing', input: { distribution: 'ad_hoc' }, expected: { method: 'POST', path: '/build/ios/signing', body: { app_id: 'ee.forgr.capgo', distribution: 'ad_hoc' } } },
      { name: 'capgo_setup_android_signing', input: {}, expected: { method: 'POST', path: '/build/android/signing', body: { app_id: 'ee.forgr.capgo' } } },
      { name: 'capgo_get_ios_device_registration_link', input: {}, expected: { method: 'POST', path: '/build/ios/devices/link', body: { app_id: 'ee.forgr.capgo' } } },
      { name: 'capgo_list_ios_devices', input: {}, expected: { method: 'GET', path: '/build/ios/devices', query: { app_id: 'ee.forgr.capgo' } } },
      { name: 'capgo_remove_ios_device', input: { udid: '00008110-000A1B2C3D4E5F60' }, expected: { method: 'DELETE', path: '/build/ios/devices', body: { app_id: 'ee.forgr.capgo', udid: '00008110-000A1B2C3D4E5F60' } } },
      { name: 'capgo_get_build_install_link', input: { job_id: 'job_1' }, expected: { method: 'POST', path: '/build/install/link', body: { app_id: 'ee.forgr.capgo', job_id: 'job_1' } } },
    ]
    for (const entry of cases) {
      const tool = MCP_TOOLS.find(candidate => candidate.name === entry.name)
      expect(tool, entry.name).toBeDefined()
      const shape = Object.keys((tool!.inputSchema as unknown as { shape: Record<string, unknown> }).shape)
      expect(shape.some(key => /token|password|secret|p8|key_content/i.test(key)), entry.name).toBe(false)
      const ctx = fakeContext({})
      await tool!.run({ appId: 'ee.forgr.capgo', ...entry.input }, ctx.ctx)
      expect(ctx.calls[0], entry.name).toMatchObject(entry.expected)
    }
  })
})

describe('hosted cloud terminal MCP', () => {
  const sessionId = '22222222-2222-4222-8222-222222222222'

  it('starts a terminal and unwraps the session', async () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_start_terminal')
    const start = fakeContext({ data: { session_id: sessionId, app_id: 'ee.forgr.capgo', status: 'active', workspace: '/workspace/project', started_at: 's', expires_at: 'e', max_duration_minutes: 60, idle_timeout_minutes: 10 } })
    const result = await tool!.run({ appId: 'ee.forgr.capgo' }, start.ctx)
    expect(start.calls[0]).toMatchObject({ method: 'POST', path: '/build/terminal', body: { app_id: 'ee.forgr.capgo' } })
    expect(result.structuredContent).toMatchObject({ data: { session_id: sessionId, status: 'active' } })
  })

  it('maps each terminal tool to its public API route', async () => {
    const cases = [
      { name: 'capgo_terminal_run_command', input: { command: 'npm -v' }, path: 'command', body: { command: 'npm -v' } },
      { name: 'capgo_terminal_read_file', input: { path: 'a.txt' }, path: 'read', body: { path: 'a.txt' } },
      { name: 'capgo_terminal_write_file', input: { path: 'a.txt', content: 'hi' }, path: 'write', body: { path: 'a.txt', content: 'hi' } },
      { name: 'capgo_stop_terminal', input: {}, path: 'stop', body: {} },
      { name: 'capgo_terminal_git_push', input: { message: 'Add login' }, path: 'git/push', body: { message: 'Add login' } },
      { name: 'capgo_terminal_git_pull', input: {}, path: 'git/pull', body: {} },
    ]
    for (const entry of cases) {
      const tool = MCP_TOOLS.find(candidate => candidate.name === entry.name)
      const ctx = fakeContext({ data: {} })
      await tool!.run({ appId: 'ee.forgr.capgo', session_id: sessionId, ...entry.input }, ctx.ctx)
      expect(ctx.calls[0], entry.name).toMatchObject({
        method: 'POST',
        path: `/build/terminal/${sessionId}/${entry.path}`,
        body: { app_id: 'ee.forgr.capgo', ...entry.body },
      })
    }
  })
  it('trims large command output to its tail instead of failing the result', async () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_terminal_run_command')
    const stdout = `${'"line"\n'.repeat(60_000)}END-OF-OUTPUT`
    const ctx = fakeContext({ data: { session_id: sessionId, tool: 'run_command', exitCode: 1, stdout, truncated: false } })
    const result = await tool!.run({ appId: 'ee.forgr.capgo', session_id: sessionId, command: 'npm run build' }, ctx.ctx)
    expect(result.isError).toBeFalsy()
    const data = (result.structuredContent as { data: { stdout: string, truncated: boolean, exitCode: number } }).data
    expect(data.truncated).toBe(true)
    expect(data.exitCode).toBe(1)
    expect(data.stdout.endsWith('END-OF-OUTPUT')).toBe(true)
    expect(result.content[0].text.length).toBeLessThanOrEqual(100_000)
  })

  it('fits the JSON-RPC envelope of any write_file content under 1 MiB', () => {
    const envelope = (content: string) => JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'capgo_terminal_write_file', arguments: { appId: 'ee.forgr.capgo', session_id: sessionId, path: 'src/a.ts', content } },
    }).length
    // Ordinary source with quotes and newlines (about 16% escaping overhead).
    expect(envelope('const x = "hello";\n'.repeat(55_000))).toBeLessThanOrEqual(MCP_MAX_BODY_BYTES)
    // Worst case: control characters escape to \u00XX, 6 bytes each.
    expect(envelope('\u0001'.repeat(1024 * 1024))).toBeLessThanOrEqual(MCP_MAX_BODY_BYTES)
  })

  it('trims large file reads to their head', async () => {
    const tool = MCP_TOOLS.find(entry => entry.name === 'capgo_terminal_read_file')
    const content = `START${'x'.repeat(200_000)}`
    const ctx = fakeContext({ data: { session_id: sessionId, tool: 'read_file', content, truncated: false } })
    const result = await tool!.run({ appId: 'ee.forgr.capgo', session_id: sessionId, path: 'big.txt' }, ctx.ctx)
    const data = (result.structuredContent as { data: { content: string, truncated: boolean } }).data
    expect(data.truncated).toBe(true)
    expect(data.content.startsWith('START')).toBe(true)
  })
})

describe('hosted MCP body byte limit', () => {
  function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(chunk)
        controller.close()
      },
    })
    return new Request('https://api.capgo.app/mcp', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)
  }

  it('counts UTF-8 bytes of a chunked body, not string length', async () => {
    // 6 x 'é' is 6 UTF-16 units but 12 bytes.
    const bytes = new TextEncoder().encode('é'.repeat(6))
    expect(await readBodyWithinBytes(streamed([bytes.slice(0, 5), bytes.slice(5)]), 11)).toBeNull()
    // A multibyte character split across chunks still decodes.
    expect(await readBodyWithinBytes(streamed([bytes.slice(0, 5), bytes.slice(5)]), 12)).toBe('é'.repeat(6))
  })

  it('counts the streamed bytes even when Content-Length claims a small body', async () => {
    const bytes = new TextEncoder().encode('x'.repeat(100))
    expect(await readBodyWithinBytes(streamed([bytes], { 'content-length': '10' }), 50)).toBeNull()
  })

  it('refuses a declared Content-Length over the limit without reading', async () => {
    const request = new Request('https://api.capgo.app/mcp', { method: 'POST', body: '{}', headers: { 'content-length': '999' } })
    expect(await readBodyWithinBytes(request, 100)).toBeNull()
    expect(request.bodyUsed).toBe(false)
  })
})
