import type { Context } from 'hono'
import type { McpDispatch } from '../../backend/functions/_backend/mcp/index.ts'
import type { MiddlewareKeyVariables } from '../../backend/functions/_backend/utils/hono.ts'
import { createMcpApp } from '../../backend/functions/_backend/mcp/index.ts'
import { MCP_PATH } from '../../backend/functions/_backend/mcp/oauth_shared.ts'
import { createAllCatch, createHono } from '../../backend/functions/_backend/utils/hono.ts'
import { getEnv } from '../../backend/functions/_backend/utils/utils.ts'
import { version } from '../../backend/functions/_backend/utils/version.ts'

/**
 * Dedicated hosted MCP worker (mcp.capgo.app). It serves only the MCP backend: the JSON-RPC
 * endpoint, OAuth and discovery. Tools replay public API requests on capgo_api through the
 * API service binding with the caller's API key, so RBAC and API key rate limits apply there.
 * api.capgo.app/mcp keeps working on capgo_api as an alias with its own resource metadata.
 */

const DEFAULT_API_DISPATCH_ORIGIN = 'https://api.capgo.app'

interface ServiceBinding {
  fetch: (request: Request) => Promise<Response>
}

function apiBinding(c: Context<MiddlewareKeyVariables>): ServiceBinding | undefined {
  return (c.env as { API?: ServiceBinding } | undefined)?.API
}

/** Sends a tool's API request to capgo_api, keeping its path, query, method, headers and body. */
export const dispatchToApi: McpDispatch = async (request, c) => {
  const api = apiBinding(c)
  if (!api) {
    return new Response(JSON.stringify({ error: 'api_unavailable', message: 'The hosted MCP worker has no API service binding.' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })
  }
  const source = new URL(request.url)
  const origin = getEnv(c, 'MCP_API_DISPATCH_ORIGIN').trim().replace(/\/+$/, '') || DEFAULT_API_DISPATCH_ORIGIN
  const target = new URL(`${source.pathname}${source.search}`, origin)
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers: request.headers,
  }
  if (request.method !== 'GET' && request.method !== 'HEAD' && request.body !== null) {
    init.body = request.body
    init.duplex = 'half'
  }
  return api.fetch(new Request(target, init))
}

const functionName = 'mcp'
// No POST /ok and /ko probes: this host serves only MCP routes.
const app = createHono(functionName, version, { probeRoutes: false })
// The bare host is what people type; send browsers to the setup page on the MCP endpoint.
app.on(['GET', 'HEAD'], '/', c => c.redirect(MCP_PATH, 302))
app.route('/', createMcpApp(dispatchToApi))
createAllCatch(app, functionName)

export default {
  fetch: app.fetch,
}
