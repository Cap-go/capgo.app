const LEGACY_MANIFEST_WARNING_CODE = 'legacy_manifest_upload'
const LEGACY_MANIFEST_WARNING = {
  code: LEGACY_MANIFEST_WARNING_CODE,
  source: 'cloudflare',
  fatal: false,
  message: 'This CLI version uses the legacy manifest upload path, which is no longer supported. Normal bundle uploads can continue, but delta/manifest uploads will fail. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
}

function usesLegacyManifestUpload(cliVersion) {
  if (typeof cliVersion !== 'string')
    return false

  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(cliVersion.trim())
  if (!match)
    return false

  const major = Number(match[1])
  const minor = Number(match[2])

  return major < 8 || (major === 8 && minor < 30)
}

// Old CLIs (up to 8.32.7) call Supabase Edge Functions on sb.capgo.app. Serve those calls
// from the Cloudflare Workers, which run the same backend routes.
const LEGACY_FUNCTIONS_PREFIX = '/functions/v1'
const LEGACY_UPLOAD_LINK_PATH = `${LEGACY_FUNCTIONS_PREFIX}/private/upload_link`
const LEGACY_CLI_UNSUPPORTED = {
  error: 'legacy_cli_unsupported',
  message: 'This CLI version is no longer supported. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
}

function legacyFunctionTarget(url) {
  if (url.hostname !== 'sb.capgo.app' || !url.pathname.startsWith(`${LEGACY_FUNCTIONS_PREFIX}/`))
    return null
  const path = url.pathname.slice(LEGACY_FUNCTIONS_PREFIX.length)
  if (path === '/bundle' || path.startsWith('/bundle/') || path === '/private/set_manifest')
    return `https://api.capgo.app${path}${url.search}`
  if (path.startsWith('/files/'))
    return `https://files.capgo.app${path}${url.search}`
  return null
}

// Auth cutover: Supabase Auth's public URL (email links, SAML ACS and metadata) goes to
// our GoTrue through the API's auth relay; the rest of sb.capgo.app stays on hosted
// Supabase. Same method, query and body; GoTrue's redirects go back to the browser.
const AUTH_PREFIX = '/auth/v1/'

function authRelayTarget(url) {
  if (url.hostname !== 'sb.capgo.app' || !url.pathname.startsWith(AUTH_PREFIX))
    return null
  return `https://api.capgo.app/private/console/auth/${url.pathname.slice(AUTH_PREFIX.length)}${url.search}`
}

// CLIs older than 8.90.1 upload with supabase-js against PostgREST on sb.capgo.app.
// The upload calls run on the API (/private/legacy_cli/rest) through the console
// query compiler instead of hosted PostgREST; other PostgREST paths stay on Supabase.
// Same lists as supabase/functions/_backend/utils/legacy_cli_rest_allowlist.ts.
const REST_PREFIX = '/rest/v1/'
const LEGACY_REST_TABLES = new Set([
  'app_versions',
  'apps',
  'channels',
])
const LEGACY_REST_RPCS = new Set([
  'cli_check_permission',
  'exist_app_v2',
  'exist_app_versions',
  'get_app_versions',
  'get_channel_current_bundle_rbac',
  'get_organization_cli_warnings',
  'get_user_id',
  'has_usage_credits_org',
  'is_allowed_action_org',
  'is_allowed_action_org_action',
  'is_paying_org',
  'is_trial_org',
  'reject_access_due_to_2fa_for_app',
  'reject_access_due_to_2fa_for_org',
  'request_actor_user_id',
])

function legacyRestTarget(url, headers) {
  const authorization = headers.get('authorization')
  if (!headers.get('capgkey') || (authorization && authorization !== `Bearer ${headers.get('apikey')}`))
    return null
  if (url.hostname !== 'sb.capgo.app' || !url.pathname.startsWith(REST_PREFIX))
    return null
  const path = url.pathname.slice(REST_PREFIX.length)
  const match = /^(rpc\/)?([a-z_][a-z0-9_]*)$/.exec(path)
  if (!match || !(match[1] ? LEGACY_REST_RPCS : LEGACY_REST_TABLES).has(match[2]))
    return null
  return `https://api.capgo.app/private/legacy_cli/rest/v1/${path}${url.search}`
}

const legacySnippet = {
  async handle(request) {
    const url = new URL(request.url)
    const authTarget = authRelayTarget(url)
    if (authTarget)
      return fetch(new Request(authTarget, request), { redirect: 'manual' })

    // Only CLIs that no longer work call this path, so answer here instead of forwarding.
    if (url.hostname === 'sb.capgo.app' && url.pathname === LEGACY_UPLOAD_LINK_PATH) {
      return new Response(JSON.stringify(LEGACY_CLI_UNSUPPORTED), {
        status: 410,
        headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' },
      })
    }

    const target = legacyFunctionTarget(url)
    if (target)
      return fetch(new Request(target, request))

    const restTarget = legacyRestTarget(url, request.headers)
    const upstream = restTarget ? new Request(restTarget, request) : request

    const isWarningsRpc = request.method === 'POST'
      && url.hostname === 'sb.capgo.app'
      && url.pathname === '/rest/v1/rpc/get_organization_cli_warnings'

    if (!isWarningsRpc)
      return fetch(upstream)

    let payload
    try {
      payload = await upstream.clone().json()
    }
    catch {
      return fetch(upstream)
    }

    if (!usesLegacyManifestUpload(payload?.cli_version))
      return fetch(upstream)

    const response = await fetch(upstream)
    if (!response.ok)
      return response

    let warnings
    try {
      warnings = await response.clone().json()
    }
    catch {
      return response
    }

    if (!Array.isArray(warnings))
      return response

    if (!warnings.some(warning => warning?.code === LEGACY_MANIFEST_WARNING_CODE))
      warnings.push(LEGACY_MANIFEST_WARNING)

    const headers = new Headers(response.headers)
    headers.delete('content-encoding')
    headers.delete('content-length')
    headers.delete('content-range')
    headers.delete('etag')
    headers.set('cache-control', 'no-store')
    headers.set('content-type', 'application/json; charset=utf-8')

    return new Response(JSON.stringify(warnings), {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  },
}

function markResponse(response) {
  if (response.status === 101)
    return response
  const marked = new Response(response.body, response)
  marked.headers.set('x-capgo-snippet', 'legacy')
  return marked
}

export default {
  async fetch(request) {
    return markResponse(await legacySnippet.handle(request))
  },
}
