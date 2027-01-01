import type { Page, Route } from '@playwright/test'
import process from 'node:process'
import * as fx from './fixtures'

// Route mocks for everything the local stack cannot serve with realistic data:
// analytics-backed edge endpoints (stats, notifications, devices, keys,
// webhooks) and the team/audit RPCs whose seed rows would expose test users.

const ORG_ID = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
const PASSWORD_POLICY = { enabled: true, min_length: 12, require_uppercase: true, require_number: true, require_special: true }

function json(route: Route, body: unknown, headers: Record<string, string> = {}) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

/** One console read or write: the PostgREST builder chain the console posts to /private/console/query. */
interface ConsoleQuery {
  kind: 'table' | 'rpc'
  name: string
  args: unknown[]
  operations: { method: string, args: any[] }[]
}

const CONSOLE_QUERY_PATH = '/private/console/query'

function parseConsoleQuery(route: Route): ConsoleQuery | null {
  const request = route.request()
  if (request.method() !== 'POST' || !request.url().includes(CONSOLE_QUERY_PATH))
    return null
  try {
    const query = request.postDataJSON() as ConsoleQuery | null
    return query && typeof query.name === 'string' ? query : null
  }
  catch {
    return null
  }
}

/** The select list without whitespace, so `'id, name'` and `'id,name'` compare equal. */
function selectedColumns(query: ConsoleQuery) {
  const select = query.operations.find(op => op.method === 'select')?.args[0]
  return typeof select === 'string' ? select.replace(/\s+/g, '') : ''
}

/**
 * Forward a console query to the local API worker. A forwarded response can send its headers
 * and then never finish a compressed body (see playwright/support/consoleQuery.ts), so ask
 * for an uncompressed body and retry a stalled read: the patched queries are all reads.
 */
async function fetchConsoleQuery(route: Route) {
  const headers = { ...route.request().headers(), 'accept-encoding': 'identity' }
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await route.fetch({ headers, timeout: 10_000 })
    }
    catch (error) {
      lastError = error
      console.warn(`[marketing-screenshots] console query fetch attempt ${attempt}/3 failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
    }
  }
  throw lastError
}

/** Answer like the console query endpoint: rows (or one row, or a bare count) wrapped in `{ data, error, count, status }`. */
function queryRows(route: Route, query: ConsoleQuery, rows: unknown[]) {
  const head = query.operations.some(op => op.method === 'select' && op.args[1]?.head)
  const single = query.operations.some(op => op.method === 'single' || op.method === 'maybeSingle')
  const data = head ? null : single ? rows[0] ?? null : rows
  return json(route, { data, error: null, count: rows.length, status: 200 })
}

function edgeResponse(path: string, url: URL, body: any): unknown {
  const days = Number(body.days ?? 7)
  if (path === '/private/sso/check-enforcement')
    return { allowed: true }
  if (path === '/private/sso/check-domain')
    return { has_sso: false }
  // Production builds fetch remote config; an empty object keeps the local defaults.
  if (path === '/private/config')
    return {}
  if (path === '/private/plans')
    return []
  // The seed app runs an old plugin; keep the legacy channel_self upgrade modal off the shots.
  if (path === '/private/legacy_channel_self')
    return { apps: [] }
  if (path === '/private/stripe_past_due')
    return { past_due: false, invoice: null }
  // The real endpoints answer with today's npm releases, so the images would change with each one.
  if (path === '/private/changelog/plugins')
    return fx.changelogPlugins()
  if (path === '/private/changelog/dependency')
    return fx.changelogDependency(url.searchParams.get('package') ?? '')
  if (path.startsWith('/statistics/org/'))
    return { global: [], byApp: [] }
  if (path === '/private/events')
    return { status: 'ok' }
  if (path === '/private/native_observe_stats')
    return body.view === 'plugins' ? fx.pluginAdoption() : fx.nativeObserve(days, body.version_group ?? 'version')
  if (path === '/private/stats/insights')
    return fx.insights(days, body.versionName)
  if (path === '/private/stats')
    return body.devicesId?.length ? fx.deployments(body.devicesId[0]) : fx.logs()
  if (path === '/private/devices')
    return fx.devices(body)
  if (path === '/private/release_live')
    return fx.releaseLive()
  if (path === '/private/bundle_install_stats')
    return fx.bundleInstallStats(days)
  if (path === '/private/update_delivery_stats')
    return fx.deliveryStats(days)
  if (path === '/notifications/providers')
    return fx.notifProviders()
  if (path === '/notifications/campaigns')
    return fx.notifCampaigns()
  if (path === '/notifications/stats')
    return fx.notifStats(url.searchParams.get('campaign_id'))
  if (path === '/notifications/settings')
    return fx.notifSettings
  if (path === '/apikey')
    return fx.apiKeys()
  if (path === '/webhooks')
    return fx.webhooks()
  if (path === '/webhooks/deliveries')
    return fx.webhookDeliveries(url.searchParams.get('webhookId') ?? 'wh-1')
  // Members and app access list which users an SSO provider manages; none in the demo.
  if (/^\/private\/sso\/providers\/[^/]+\/managed$/.test(path))
    return { users: {} }
  if (path.startsWith('/private/sso/providers'))
    return fx.ssoProviders()
  if (path === '/private/sso/sp-metadata')
    return fx.ssoMetadata
  if (path.startsWith('/private/role_bindings/'))
    return []
  const usage = path.match(/\/statistics\/app\/[^/]+\/(bundle_usage|native_usage)/)
  if (usage)
    return fx.usage(usage[1] as 'bundle_usage' | 'native_usage', url.searchParams.get('from')!, url.searchParams.get('to')!)
  return undefined
}

export async function installMocks(page: Page) {
  // `bun run serve:worktree` points the console at the local API worker.
  const apiHost = `127.0.0.1:${8787 + Number(process.env.CLOUDFLARE_WORKER_PORT_OFFSET || '0')}`
  await page.route(url => url.host === apiHost || url.pathname.includes('/functions/v1/'), async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
      })
    }
    const url = new URL(request.url())
    const path = url.pathname.replace(/^.*\/functions\/v1/, '')
    let body: any = {}
    try {
      body = request.postDataJSON() ?? {}
    }
    catch {}
    const response = edgeResponse(path, url, body)
    if (response !== undefined)
      return json(route, response)
    // Auth, console queries, and everything else the seeded local stack serves for real.
    if (!path.startsWith('/private/console/'))
      console.warn(`[marketing-screenshots] unmocked ${request.method()} ${path}, forwarding to the local API`)
    return route.fallback()
  })

  // Registered after the catch-all, so it runs first; unmatched queries fall back to it and reach the API.
  const tableRows: Record<string, (query: ConsoleQuery) => unknown[]> = {
    compatibility_events: (query) => {
      const unresolvedOnly = query.operations.some(op => op.method === 'is' && op.args[0] === 'resolved_at' && op.args[1] === null)
      return fx.compatibilityEvents().filter(row => !unresolvedOnly || !row.resolved_at)
    },
    audit_logs: () => fx.auditLogs(),
  }
  const rpcRows: Record<string, () => unknown> = {
    get_org_members_rbac: () => fx.orgMembersRbac(),
    get_org_members: () => fx.orgMembers(),
    check_org_members_2fa_enabled: () => fx.members2fa(),
    check_org_members_password_policy: () => fx.people.map(p => ({ user_id: p.uid, password_policy_compliant: true, first_name: '', last_name: '' })),
    get_app_access_rbac: () => fx.appAccess(),
  }
  // Present a hardened org (2FA, password policy) without gating the seed login.
  const hardenOrg = (org: any) => ({ ...org, enforcing_2fa: true, enforce_hashed_api_keys: true, password_policy_config: PASSWORD_POLICY })
  const keepInDemoTime = (row: any) => Date.parse(row.updated_at) > fx.NOW ? { ...row, updated_at: new Date(fx.NOW).toISOString() } : row
  const patchRows: Record<string, (data: any) => any> = {
    get_orgs_v7: data => Array.isArray(data)
      ? data.map((org: any) => org.gid === ORG_ID ? { ...hardenOrg(org), '2fa_has_access': true, 'password_has_access': true } : org)
      : data,
    // A video step that saves a channel stamps it with the real time of the database.
    channels: data => Array.isArray(data) ? data.map(keepInDemoTime) : data && keepInDemoTime(data),
    orgs: data => Array.isArray(data) ? data.map(hardenOrg) : data && hardenOrg(data),
  }

  await page.route(url => url.pathname.endsWith(CONSOLE_QUERY_PATH), async (route) => {
    const query = parseConsoleQuery(route)
    if (!query)
      return route.fallback()
    if (query.kind === 'table' && tableRows[query.name])
      return queryRows(route, query, tableRows[query.name](query))
    if (query.kind === 'rpc' && rpcRows[query.name])
      return json(route, { data: rpcRows[query.name](), error: null, count: null, status: 200 })
    if (query.kind === 'table' && query.name === 'channels') {
      const columns = selectedColumns(query)
      // The live panel falls back to this query for rollout state; the mocked release payload already carries it.
      // Hiding the public channels also hides the "deploy the latest bundle" banner: the demo keeps production behind beta.
      if (columns.startsWith('rollout_enabled') || columns.startsWith('id,name,ios'))
        return queryRows(route, query, [])
    }
    const patch = patchRows[query.name]
    // Only reads are patched (and retried by fetchConsoleQuery); writes go straight through.
    const writes = query.kind === 'table' && query.operations.some(op => ['insert', 'update', 'upsert', 'delete'].includes(op.method))
    if (!patch || writes)
      return route.fallback()
    const res = await fetchConsoleQuery(route)
    let body: any
    try {
      body = await res.json()
    }
    catch {
      return route.fulfill({ response: res })
    }
    return route.fulfill({ response: res, body: JSON.stringify(body?.data === undefined ? body : { ...body, data: patch(body.data) }) })
  })
  await page.route('https://registry.npmjs.org/**', route => json(route, { 'dist-tags': { 'latest': '8.42.3', 'lts-v7': '7.51.23', 'lts-v6': '6.51.23', 'lts-v5': '5.51.23' } }))
}

const IDENTITY_MAP: Record<string, string> = {
  'test@capgo.app': 'demo@capgo.app',
  'test2@capgo.app': 'maya@example.com',
  'admin@capgo.app': 'jordan@example.com',
  'test Capgo': 'Demo User',
}

/** Replace seed-account identities left in the rendered page with neutral demo ones. */
export async function maskIdentities(page: Page) {
  await page.evaluate((map) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const [from, to] of Object.entries(map)) {
        if (node.nodeValue?.includes(from))
          node.nodeValue = node.nodeValue.replaceAll(from, to)
      }
    }
  }, IDENTITY_MAP)
}
