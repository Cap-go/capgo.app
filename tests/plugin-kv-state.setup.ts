/**
 * Setup of `bun run test:cloudflare:plugin:kv`: the plugin test files run
 * against the KV plugin state instead of the database.
 *
 * The plugin worker runs with PLUGIN_STATE_KV=on, authoritative and strict
 * (a request answered from the state fails if it opens a database
 * connection). Here, the sync switch is turned on, every app gets its first
 * full sync, and every request to a plugin endpoint first drains the sync
 * queue: the KV state then holds what the test wrote, as it would a few
 * seconds after the write in production.
 */
import { Pool } from 'pg'
import { afterAll, beforeAll, expect } from 'vitest'
import { API_SECRET, CLOUDFLARE_API_URL, CLOUDFLARE_PLUGIN_URL, POSTGRES_URL } from './test-utils.ts'

const PLUGIN_PATHS = ['/updates', '/channel_self', '/stats', '/plugin/']
const DRAIN_TIMEOUT_MS = 90_000
/** X-Plugin-State values that mean the KV state did not answer the request alone. */
const FAILED_STATES = new Set(['kv-escaped', 'fallback', 'miss', 'error'])
/** X-Plugin-State of every plugin response of this test file ('none': answered before the state was read). */
const responseStates = new Map<string, number>()

const originalFetch = globalThis.fetch.bind(globalThis)
let draining: Promise<void> | null = null
let setupPool: Pool | null = null

function getSetupPool(): Pool {
  setupPool ??= new Pool({ connectionString: POSTGRES_URL, max: 1 })
  return setupPool
}

async function hasPendingPluginStateSync(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ pending: boolean }>(`SELECT EXISTS (SELECT 1 FROM public.plugin_state_sync_pending)
    OR EXISTS (SELECT 1 FROM public.plugin_state_sync_state WHERE id AND backfill_done_at IS NULL) AS pending`)
  return Boolean(rows[0]?.pending)
}

async function drainOnce() {
  const pool = getSetupPool()
  // Fast path: when no DB writes enqueued sync work since the last request,
  // skip marker updates, cooldown clearing, and the HTTP drain round-trip.
  const deadline = Date.now() + DRAIN_TIMEOUT_MS
  if (!(await hasPendingPluginStateSync(pool))) {
    // A QueueDispatcher-driven sync drain may still have left a cache purge queued.
    await drainUpdatesCachePurge(pool, deadline)
    return
  }

  while (Date.now() < deadline) {
    // Local SQLite KV has no 1-write/sec rate limit; clear test cooldowns so
    // back-to-back mutations in the same test file drain immediately.
    await pool.query('DELETE FROM public.plugin_state_sync_cooldowns')
    // CI quiesces the scheduler. Advance the local fixture's real marker
    // explicitly; claims still have to defer until a later committed marker.
    await pool.query('SELECT public.touch_read_replica_commit_marker()')
    const response = await originalFetch(`${CLOUDFLARE_API_URL}/triggers/plugin_state_sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apisecret': API_SECRET },
      body: JSON.stringify({ drain: true }),
    })
    const body = await response.json().catch(() => null) as { claims?: number, failed?: number } | null
    if (!response.ok)
      throw new Error(`plugin state sync drain failed: ${response.status} ${JSON.stringify(body)}`)
    if (body?.failed)
      throw new Error(`plugin state sync failed for ${body.failed} app(s)`)
    // Only an empty pending queue proves that the writer has caught up with fixtures.
    if (!(await hasPendingPluginStateSync(pool))) {
      await drainUpdatesCachePurge(pool, deadline)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('plugin state sync did not settle')
}

/**
 * The local QueueDispatcher also runs sync drains from database wakeups. Those
 * leave the plugin cache purge to the purge queue instead of purging inline,
 * so an empty sync queue alone does not mean /updates answers from the new
 * state: drain the purge queue too.
 */
async function drainUpdatesCachePurge(pool: Pool, deadline: number) {
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ pending: boolean }>('SELECT EXISTS (SELECT 1 FROM public.updates_cache_purge_pending) AS pending')
    if (!rows[0].pending)
      return
    const response = await originalFetch(`${CLOUDFLARE_API_URL}/triggers/updates_cache_purge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apisecret': API_SECRET },
      body: JSON.stringify({ wake: true }),
    })
    await response.body?.cancel()
    if (!response.ok)
      throw new Error(`updates cache purge drain failed: ${response.status}`)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('updates cache purge did not settle')
}

/** Drains the sync queue; concurrent callers share one drain. */
export function drainPluginStateSync() {
  draining ??= drainOnce().finally(() => {
    draining = null
  })
  return draining
}

function isPluginRequest(input: Parameters<typeof fetch>[0]) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!raw.startsWith(CLOUDFLARE_PLUGIN_URL))
    return false
  const path = new URL(raw).pathname
  return PLUGIN_PATHS.some(prefix => path.startsWith(prefix))
}

/** Only requests for nonexistent apps may miss after the setup's full drain. */
async function assertUnpublishedAppMiss(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1], requestCopy: Pick<Request, 'method' | 'json'> | null) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const method = init?.method ?? requestCopy?.method ?? 'GET'
  let appId: unknown
  if (method === 'GET' || method === 'DELETE') {
    appId = new URL(raw).searchParams.get('app_id')
  }
  else {
    const payload: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : await requestCopy?.json()
    const data = Array.isArray(payload) ? payload[0] : payload
    appId = data && typeof data === 'object' && 'app_id' in data ? data.app_id : undefined
  }
  if (typeof appId !== 'string' || !appId)
    throw new Error('Cannot verify unpublished-app fallback without an app id')
  const pool = getSetupPool()
  const { rows } = await pool.query<{ exists: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM public.apps WHERE app_id = $1) AS exists', [appId],
  )
  expect(rows[0].exists, 'A published fixture app must be served by KV after the setup drain').toBe(false)
}

globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (!isPluginRequest(input))
    return originalFetch(input, init)
  const requestCopy = input instanceof Request ? input.clone() : null
  await drainPluginStateSync()
  const response = await originalFetch(input, init)
  const state = response.headers.get('X-Plugin-State') ?? 'none'
  if (state === 'miss')
    await assertUnpublishedAppMiss(input, init, requestCopy)
  const countedState = state === 'miss' ? 'unpublished-app-miss' : state
  responseStates.set(countedState, (responseStates.get(countedState) ?? 0) + 1)
  return response
}) as typeof fetch

beforeAll(async () => {
  const pool = getSetupPool()
  await pool.query(`
    INSERT INTO private.settings (name, value) VALUES ('CAPGO_PLUGIN_STATE_SYNC_ENABLED', 'true')
    ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`)
  await pool.query('SELECT public.enqueue_plugin_state_full_sync(NULL)')
  await drainPluginStateSync()
}, 120_000)

afterAll(async () => {
  const summary = Object.fromEntries(responseStates)
  console.info('[plugin-kv-state] plugin responses by X-Plugin-State', summary)
  if (setupPool) {
    const pool = setupPool
    setupPool = null
    await pool.end()
  }
  // Published fixture apps must use KV; verified nonexistent apps use replicas.
  expect([...responseStates.keys()].filter(state => FAILED_STATES.has(state))).toEqual([])
})
