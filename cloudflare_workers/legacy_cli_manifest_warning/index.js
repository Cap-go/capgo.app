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

// Capgo Cloud no longer runs Supabase Edge Functions. Serve every /functions/v1/* call
// on sb.capgo.app (old CLIs, old plugin clients, and legacy trigger/webhook callers) from
// the Cloudflare Workers that implement the same routes (mirrors selfhost/capgo-proxy).
const LEGACY_FUNCTIONS_PREFIX = '/functions/v1'
const LEGACY_UPLOAD_LINK_PATH = `${LEGACY_FUNCTIONS_PREFIX}/private/upload_link`
const LEGACY_CLI_UNSUPPORTED = {
  error: 'legacy_cli_unsupported',
  message: 'This CLI version is no longer supported. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
}

function matchesRoute(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`)
}

function legacyFunctionTarget(url) {
  if (url.hostname !== 'sb.capgo.app' || !url.pathname.startsWith(`${LEGACY_FUNCTIONS_PREFIX}/`))
    return null
  const path = url.pathname.slice(LEGACY_FUNCTIONS_PREFIX.length)
  if (matchesRoute(path, '/updates') || matchesRoute(path, '/stats') || matchesRoute(path, '/channel_self'))
    return `https://plugin.capgo.app${path}${url.search}`
  if (matchesRoute(path, '/updates_debug'))
    return `https://plugin.capgo.app/updates${path.slice('/updates_debug'.length)}${url.search}`
  if (matchesRoute(path, '/files') || matchesRoute(path, '/private/files') || matchesRoute(path, '/private/download_link'))
    return `https://files.capgo.app${path}${url.search}`
  return `https://api.capgo.app${path}${url.search}`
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

// Hosted PostgREST is closed to API clients. CLIs older than 8.90.1 call it with
// supabase-js on sb.capgo.app: those calls run on the API (/private/legacy_cli/rest)
// through the console query compiler. Our own services (secret key) still pass;
// every other /rest/v1 call gets a 403.
// Same lists as supabase/functions/_backend/utils/legacy_cli_rest_allowlist.ts.
const REST_PREFIX = '/rest/v1/'
const LEGACY_REST_TABLES = new Set([
  'app_versions',
  'apps',
  'channels',
  'manifest',
  'orgs',
])
const LEGACY_REST_RPCS = new Set([
  'check_org_members_2fa_enabled',
  'check_org_members_password_policy',
  'cli_check_permission',
  'exist_app_v2',
  'exist_app_versions',
  'get_app_versions',
  'get_channel_current_bundle_rbac',
  'get_org_members',
  'get_organization_cli_warnings',
  'get_orgs_v7',
  'get_user_id',
  'has_2fa_enabled',
  'has_usage_credits_org',
  'is_allowed_action_org',
  'is_allowed_action_org_action',
  'is_paying_org',
  'is_trial_org',
  'reject_access_due_to_2fa_for_app',
  'reject_access_due_to_2fa_for_org',
  'request_actor_email_adress',
  'request_actor_user_id',
])
const REST_CLOSED = {
  code: '42501',
  details: null,
  hint: null,
  message: 'This API is not public. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
}

function isRestPath(url) {
  return url.hostname === 'sb.capgo.app' && url.pathname.startsWith(REST_PREFIX)
}

// An old CLI sends its Capgo API key in `capgkey` and the publishable key as bearer.
function legacyRestTarget(url, headers) {
  const authorization = headers.get('authorization')
  if (!headers.get('capgkey') || (authorization && authorization !== `Bearer ${headers.get('apikey')}`))
    return null
  const path = url.pathname.slice(REST_PREFIX.length)
  const match = /^(rpc\/)?([a-z_][a-z0-9_]*)$/.exec(path)
  if (!match || !(match[1] ? LEGACY_REST_RPCS : LEGACY_REST_TABLES).has(match[2]))
    return null
  return `https://api.capgo.app/private/legacy_cli/rest/v1/${path}${url.search}`
}

// Supabase still checks the key; this only keeps the public keys out.
function isInternalRestCall(headers) {
  return headers.get('apikey')?.startsWith('sb_secret_') === true
}

function restClosed() {
  return new Response(JSON.stringify(REST_CLOSED), {
    status: 403,
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' },
  })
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
    if (target) {
      const response = await fetch(new Request(target, request))
      // Legacy readiness probes expect the Edge Function's exact text body.
      if (request.method === 'GET' && url.pathname === `${LEGACY_FUNCTIONS_PREFIX}/triggers/health` && response.status === 200) {
        const health = await response.clone().json().catch(() => null)
        if (health?.status === 'ok')
          return new Response('OK', { headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=UTF-8' } })
      }
      return response
    }

    if (!isRestPath(url))
      return fetch(request)
    if (isInternalRestCall(request.headers))
      return fetch(request)
    const restTarget = legacyRestTarget(url, request.headers)
    if (!restTarget)
      return restClosed()
    const upstream = new Request(restTarget, request)

    const isWarningsRpc = request.method === 'POST'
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
