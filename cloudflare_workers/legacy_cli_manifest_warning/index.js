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

// sb.capgo.app was the hosted Supabase project's address. Supabase serves nothing on it
// any more: this snippet answers every request on the host itself or sends it to our
// Workers, so released CLIs, old plugin clients and Auth links keep working without it.
const LEGACY_HOST = 'sb.capgo.app'
const NOT_SERVED = {
  error: 'not_found',
  message: 'This endpoint is no longer served. Upgrade to the latest CLI by running the same command with npx @capgo/cli@latest.',
}

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' },
  })
}

// Every /functions/v1/* call (old CLIs, old plugin clients, and legacy trigger/webhook
// callers) goes to the Cloudflare Workers that implement the same routes (mirrors
// selfhost/capgo-proxy).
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
  if (!url.pathname.startsWith(`${LEGACY_FUNCTIONS_PREFIX}/`))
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

// Our GoTrue's public URL (email links, SAML entity ID, ACS and metadata) is on this
// host: relay it to GoTrue through the API's auth relay. Same method, query and body;
// GoTrue's redirects go back to the browser.
const AUTH_PREFIX = '/auth/v1/'

function authRelayTarget(url) {
  if (!url.pathname.startsWith(AUTH_PREFIX))
    return null
  return `https://api.capgo.app/private/console/auth/${url.pathname.slice(AUTH_PREFIX.length)}${url.search}`
}

// CLIs older than 8.90.1 call PostgREST with supabase-js on this host: those calls run
// on the API (/private/legacy_cli/rest) through the console query compiler. Every
// other /rest/v1 call gets a PostgREST-shaped 403.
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

function restClosed() {
  return jsonResponse(REST_CLOSED, 403)
}

async function forwardLegacyFunction(request, url, target) {
  if (url.pathname === LEGACY_UPLOAD_LINK_PATH) {
    return jsonResponse(LEGACY_CLI_UNSUPPORTED, 410)
  }

  const response = await fetch(new Request(target, request))
  // Legacy readiness probes expect the Edge Function's exact text body.
  if (request.method !== 'GET' || url.pathname !== `${LEGACY_FUNCTIONS_PREFIX}/triggers/health` || response.status !== 200)
    return response

  const health = await response.clone().json().catch(() => null)
  if (health?.status !== 'ok')
    return response
  return new Response('OK', { headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=UTF-8' } })
}

const legacySnippet = {
  async handle(request) {
    const url = new URL(request.url)
    // The rule selects only this host; leave anything else untouched. A fully qualified
    // `sb.capgo.app.` is the same host and must not fall through to the origin.
    if (url.hostname.replace(/\.+$/, '') !== LEGACY_HOST)
      return fetch(request)

    const authTarget = authRelayTarget(url)
    if (authTarget)
      return fetch(new Request(authTarget, request), { redirect: 'manual' })

    const target = legacyFunctionTarget(url)
    if (target)
      return forwardLegacyFunction(request, url, target)

    // Nothing else on this host is served: never fall through to the old Supabase origin.
    if (!url.pathname.startsWith(REST_PREFIX))
      return jsonResponse(NOT_SERVED, 404)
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
